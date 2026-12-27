import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

// A single controller arbitrates keyboard focus, hover and rich summaries. Only
// the active target needs a popover, even in a table with thousands of rows.
const richTargets = new WeakMap<Element, (index: number | null) => void>();

export function HintTarget({className, stale, children, summary, focusable}: {
  className: string; stale: boolean; children: ReactNode; summary: (active: number) => ReactNode; focusable: boolean;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  const [index, show] = useState<number | null>(null);
  useLayoutEffect(() => {
    const node = ref.current!;
    richTargets.set(node, show);
    return () => { richTargets.delete(node); };
  }, []);
  return <span className={className} ref={ref} data-stale={stale} role="group" aria-label="额度概览"
    tabIndex={focusable ? 0 : undefined}>
    {children}
    {index !== null && ref.current && <HintPanel anchor={ref.current} variant="quota-summary">{summary(index)}</HintPanel>}
  </span>;
}

function HintPanel({anchor, variant, children}: {anchor: Element; variant: string; children: ReactNode}) {
  const id = useId();
  const panel = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const el = panel.current!;
    const previous = anchor.getAttribute('aria-describedby');
    anchor.setAttribute('aria-describedby', previous ? previous + ' ' + id : id);
    el.showPopover();
    function position() {
      const a = anchor.getBoundingClientRect();
      const {width, height} = el.getBoundingClientRect();
      const gap = 8;
      const below = innerHeight - a.bottom;
      const above = a.top;
      const left = a.left >= width + 2*gap;
      const right = a.right + width + 2*gap <= innerWidth;
      const side = (left || right) && (variant === 'quota-summary' || Math.max(above,below) < height + 2*gap);
      const x = side ? (left ? a.left - width - gap : a.right + gap) : (a.left + a.right - width)/2;
      const y = side ? (a.top + a.bottom - height)/2 :
        below >= height + 2*gap || below >= above ? a.bottom + gap : a.top - height - gap;
      el.style.left = Math.round(Math.max(gap, Math.min(x, innerWidth - width - gap))) + 'px';
      el.style.top = Math.round(Math.max(gap, Math.min(y, innerHeight - height - gap))) + 'px';
    }
    position();
    const observer = new ResizeObserver(position);
    observer.observe(el);
    observer.observe(anchor);
    return () => {
      observer.disconnect();
      if (previous) anchor.setAttribute('aria-describedby', previous);
      else anchor.removeAttribute('aria-describedby');
    };
  }, [anchor,id,variant]);
  return <span className={'hint-panel ' + variant} popover="manual" role="tooltip" ref={panel} id={id}>{children}</span>;
}

function TextHint({anchor}: {anchor: HTMLElement | SVGElement}) {
  const {hint, hintHeading, hintRows, hintNote} = anchor.dataset;
  const rows: [string,string][] = hintRows ? JSON.parse(hintRows) : [];
  const root = anchor.getRootNode();
  // The canvas replaces its shadow contents when switching vaults. Mount inside
  // a dedicated child so React can still clean up after the host is detached.
  const container = anchor.closest('dialog') ?? (root instanceof ShadowRoot && root.querySelector('[data-hint-host]') || document.body);
  return createPortal(
    <HintPanel anchor={anchor} variant={hintHeading ? 'detail-hint' : 'text-hint'}>
      {hintHeading ? <>
        <b>{hintHeading}</b>
        {rows.map(([label,value]) => !!value && <span key={label} className="hint-row"><span>{label}</span><span>{value}</span></span>)}
        {hintNote && <span className="hint-note">{hintNote}</span>}
      </> : hint}
    </HintPanel>, container);
}

type Anchor = HTMLElement | SVGElement;
export function HintLayer() {
  const [active, setActive] = useState<{anchor: Anchor} | null>(null);
  useLayoutEffect(() => {
    const controller = new AbortController();
    const options = {capture:true, signal:controller.signal};
    let target: Anchor | undefined;
    let timer: number | undefined;
    let index = -1;
    let visible = false;
    function close() {
      clearTimeout(timer);
      observer.disconnect();
      if (target && visible) {
        richTargets.get(target)?.(null);
        setActive(null);
      }
      target = undefined;
      visible = false;
    }
    const observer = new MutationObserver(records => {
      if (!target?.isConnected || !target.getClientRects().length) close();
      else if (!richTargets.has(target) && records.some(record => record.type === 'attributes')) {
        if (target.dataset.hint || target.dataset.hintHeading) setActive({anchor:target});
        else close();
      }
    });
    function reveal() {
      if (!target?.isConnected || !target.getClientRects().length || target.closest('[inert], [aria-hidden=true].pass-face')) {
        close();
        return;
      }
      visible = true;
      const show = richTargets.get(target);
      if (show) show(index);
      else setActive({anchor:target});
      // Monitor only this anchor and its ancestor chain for changes or removal.
      observer.observe(target, {attributes:true,attributeFilter:['data-hint','data-hint-heading','data-hint-rows','data-hint-note']});
      for (let node: Node | null = target; node; node = node instanceof ShadowRoot ? node.host : node.parentNode) {
        if (node !== target) observer.observe(node, {childList:true});
      }
    }
    // Browsers can deliver a scroll event after pointerover or focusin when
    // bringing the control into view. Keep the pending hint if it still applies.
    function onScroll() {
      if (visible || !target?.matches(':hover, :focus-within')) close();
    }
    // Transitions between elements in the same shadow tree stop at its root.
    const roots = new WeakSet<ShadowRoot>();
    function enter(event: PointerEvent | FocusEvent) {
      const pointer = event instanceof PointerEvent;
      if (pointer && (event.buttons || event.pointerType === 'touch')) { close(); return; }
      const path = event.composedPath();
      const first = path[0];
      for (const root of path) {
        if (!(root instanceof ShadowRoot) || roots.has(root)) continue;
        roots.add(root);
        root.addEventListener('pointerover',enter as EventListener,options);
        root.addEventListener('pointerout',leave as EventListener,options);
        root.addEventListener('focusin',enter as EventListener,options);
        root.addEventListener('focusout',leave as EventListener,options);
        root.addEventListener('scroll',onScroll,options);
      }
      if (!pointer && (!(first instanceof Element) || !first.matches(':focus-visible'))) return;
      const next = path.find((el): el is Anchor => (el instanceof HTMLElement || el instanceof SVGElement)
        && !!(richTargets.has(el) || el.dataset.hint || el.dataset.hintHeading));
      if (!next || next.closest('.label-popover, [inert]')) { close(); return; }
      const item = first instanceof Element ? first.closest<HTMLElement>('[data-index]') : null;
      index = item ? Number(item.dataset.index) : -1;
      if (target === next) {
        if (visible) richTargets.get(next)?.(index);
        return;
      }
      close();
      target = next;
      timer = window.setTimeout(reveal, pointer ? 240 : 60);
    }
    function leave(event: PointerEvent | FocusEvent) {
      if (!target) return;
      const next = event.relatedTarget;
      if (next instanceof Node && target.contains(next)) return;
      close();
    }
    window.addEventListener('pointerover',enter,options);
    window.addEventListener('focusin',enter,options);
    window.addEventListener('pointerout',leave,options);
    window.addEventListener('focusout',leave,options);
    window.addEventListener('keydown',e => {
      if (e.key === 'Escape' && visible) {
        e.preventDefault();
        e.stopImmediatePropagation();
      }
      close();
    },options);
    window.addEventListener('scroll',onScroll,options);
    for (const type of ['wheel','resize','pointerdown','pointercancel','contextmenu','dragstart']) {
      window.addEventListener(type,close,options);
    }
    window.addEventListener('blur',close,{signal:controller.signal});
    document.addEventListener('visibilitychange',close,options);
    return () => { controller.abort(); close(); };
  }, []);
  return active && <TextHint anchor={active.anchor}/>;
}
