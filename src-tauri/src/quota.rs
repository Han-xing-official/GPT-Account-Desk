use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum QuotaStatus {
    Available,
    LimitReached,
    WorkspaceLimited,
    Unknown,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QuotaWindow {
    pub used_percent: f64,
    pub duration_minutes: Option<u32>,
    pub resets_at: Option<u64>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Quota {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub skydive: Option<SkydiveQuota>,
    pub windows: Vec<QuotaWindow>,
    pub reset_cards: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cards_checked_at: Option<u64>,
    pub next_card_expiry: Option<u64>,
    #[serde(default)]
    pub card_expiries: Vec<u64>,
    pub status: QuotaStatus,
}

// Keep the Skydive allowance out of Codex availability, usage history and reset pairs.
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum SkydiveQuota {
    Shared,
    Separate {
        windows: Vec<QuotaWindow>,
        trial: bool,
        will_reset: Option<bool>,
    },
}

pub fn shared_skydive(plan: Option<&str>) -> bool {
    matches!(
        plan.unwrap_or_default()
            .trim()
            .to_ascii_lowercase()
            .as_str(),
        "pro"
            | "prolite"
            | "promax"
            | "pro100"
            | "pro200"
            | "pro500"
            | "self_serve_business_prolite"
    )
}

impl Quota {
    pub fn skydive_needs_poll(&self, time: u64) -> bool {
        matches!(&self.skydive, Some(SkydiveQuota::Separate { windows, will_reset, .. })
        if windows.iter().any(|w| match w.resets_at {
            Some(t) if t <= time => *will_reset != Some(false),
            Some(t) if t <= time + 60 && *will_reset != Some(false) => true,
            _ => w.used_percent < 100.,
        }))
    }

    pub(crate) fn retain_card_inventory(
        &mut self,
        at: u64,
        previous: &Self,
        previous_at: u64,
    ) -> bool {
        let previous_at = previous.cards_checked_at.unwrap_or(previous_at);
        if previous.reset_cards.is_some()
            && (self.reset_cards.is_none() || self.cards_checked_at.unwrap_or(at) < previous_at)
        {
            self.reset_cards = previous.reset_cards;
            self.cards_checked_at = Some(previous_at);
            self.next_card_expiry = previous.next_card_expiry;
            self.card_expiries.clone_from(&previous.card_expiries);
            return true;
        }
        false
    }
}

// Timestamp, window percentages used, and window reset timestamps.
#[derive(Clone, Deserialize, Serialize)]
pub struct QuotaSample(pub u64, pub f64, pub Option<u64>, pub f64, pub Option<u64>);

#[derive(Clone, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QuotaConsumption {
    pub since: Option<u64>,
    pub short: Option<f64>,
    pub week: Option<f64>,
}

impl QuotaConsumption {
    pub fn fill_missing(&mut self, sample: &QuotaSample) {
        let current = |used, reset: Option<u64>| reset.filter(|at| *at > sample.0).map(|_| used);
        if self.short.is_none() {
            self.short = current(sample.1, sample.2);
        }
        if self.week.is_none() {
            self.week = current(sample.3, sample.4);
        }
        if self.short.is_some() || self.week.is_some() {
            self.since.get_or_insert(sample.0);
        }
    }

    pub fn from_history(history: &[QuotaSample], last: Option<&QuotaSample>) -> Self {
        let mut total = Self::default();
        let mut samples = history.iter().chain(last);
        if let Some(mut previous) = samples.next() {
            for sample in samples {
                total.record(previous, sample);
                previous = sample;
            }
        }
        total
    }

    pub fn record(&mut self, before: &QuotaSample, after: &QuotaSample) {
        if before.0 > after.0 {
            return;
        }
        let delta = |old, reset, used, next_reset| {
            let reset = reset?;
            let next_reset = next_reset?;
            // Timestamps have second precision. Only a positive change in
            // the same active window is meaningful when the times tie.
            if before.0 == after.0 && (reset != next_reset || used <= old) {
                return None;
            }
            if reset == next_reset && after.0 < reset && used >= old {
                Some(used - old)
            } else if before.0 < reset && reset <= after.0 && after.0 < next_reset {
                Some(used)
            } else {
                None
            }
        };
        let short = delta(before.1, before.2, after.1, after.2);
        let week = delta(before.3, before.4, after.3, after.4);
        if short.is_some() || week.is_some() {
            self.since.get_or_insert(before.0);
        }
        if let Some(used) = short {
            self.short = Some(self.short.unwrap_or_default() + used);
        }
        if let Some(used) = week {
            self.week = Some(self.week.unwrap_or_default() + used);
        }
    }
}

fn window_sample(
    observation: &crate::model::Observation,
    require_both: bool,
) -> Option<QuotaSample> {
    let at = observation.online_verified_at?;
    let quota = observation.quota.as_ref()?;
    if !matches!(
        quota.status,
        QuotaStatus::Available | QuotaStatus::LimitReached
    ) {
        return None;
    }
    let short = quota
        .windows
        .iter()
        .find(|window| window.duration_minutes == Some(300));
    let week = quota
        .windows
        .iter()
        .find(|window| window.duration_minutes == Some(10_080));
    if (require_both && (short.is_none() || week.is_none())) || (short.is_none() && week.is_none())
    {
        return None;
    }
    Some(QuotaSample(
        at,
        short.map_or(0.0, |window| window.used_percent),
        short.and_then(|window| window.resets_at),
        week.map_or(0.0, |window| window.used_percent),
        week.and_then(|window| window.resets_at),
    ))
}

#[cfg(test)]
pub fn sample(observation: &crate::model::Observation) -> Option<QuotaSample> {
    // Managed history also contributes reset pairs for local log attribution.
    if observation.identity_unverified
        || !matches!(observation.state, crate::model::ConnectionState::Connected)
    {
        return None;
    }
    window_sample(observation, true)
}

pub fn usage_sample(observation: &crate::model::Observation) -> Option<QuotaSample> {
    // Failed refreshes can retain the last verified quota and its original timestamp.
    window_sample(observation, false)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accumulates_confirmed_window_usage_across_known_resets() {
        let first = QuotaSample(10, 20.0, Some(100), 30.0, Some(400));
        let second = QuotaSample(80, 35.0, Some(100), 33.0, Some(400));
        let third = QuotaSample(110, 4.0, Some(200), 36.0, Some(400));
        let mut total = QuotaConsumption::from_history(&[first, second], Some(&third));
        assert_eq!(
            (total.since, total.short, total.week),
            (Some(10), Some(19.0), Some(6.0))
        );
        let reset_early = QuotaSample(130, 1.0, Some(240), 37.0, Some(400));
        total.record(&third, &reset_early);
        assert_eq!((total.short, total.week), (Some(19.0), Some(7.0)));
    }

    #[test]
    fn counts_same_second_increments_without_replaying_duplicates_or_resets() {
        let first = QuotaSample(10, 17.0, Some(100), 38.0, Some(400));
        let second = QuotaSample(10, 29.0, Some(100), 38.0, Some(400));
        let last = QuotaSample(11, 32.0, Some(100), 40.0, Some(400));
        let mut total = QuotaConsumption::default();
        total.fill_missing(&first);
        total.record(&first, &second);
        assert_eq!(total.short, Some(29.0));
        total.record(&second, &second);
        total.record(&second, &QuotaSample(10, 50.0, Some(200), 30.0, Some(400)));
        total.record(&second, &QuotaSample(9, 60.0, Some(100), 50.0, Some(400)));
        total.record(&second, &last);
        assert_eq!((total.short, total.week), (Some(32.0), Some(40.0)));
    }

    #[test]
    fn seeds_each_window_from_a_verified_reading_and_keeps_existing_totals() {
        let first = QuotaSample(10, 20.0, Some(100), 0.0, None);
        let next = QuotaSample(20, 26.0, Some(100), 4.0, Some(400));
        let mut total = QuotaConsumption::default();
        total.fill_missing(&first);
        assert_eq!(
            (total.since, total.short, total.week),
            (Some(10), Some(20.0), None)
        );
        total.record(&first, &next);
        total.fill_missing(&next);
        assert_eq!(
            (total.since, total.short, total.week),
            (Some(10), Some(26.0), Some(4.0))
        );
    }
}
