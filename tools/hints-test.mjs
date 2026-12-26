import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {chromium} from 'playwright-core';

// Exercise actual browser focus and popover behaviour without a desktop profile.
const js = await build({
  bundle:true, write:false, jsx:'automatic', define:{'process.env.NODE_ENV':'"production"'},
  stdin:{loader:'tsx', resolveDir:process.cwd(), contents:`
    import {HintLayer} from './src/hints';
    import {createRoot} from 'react-dom/client';
    createRoot(document.getElementById('app')).render(<>
      <HintLayer/>
      <button data-hint="工具提示">操作</button>
      <button disabled data-hint="禁用原因">禁用</button>
      <button data-hint-heading="订阅期限" data-hint-rows='[["状态","剩余 10 天"]]'>日期</button>
      <dialog><button data-hint="弹窗说明">弹窗内操作</button></dialog>
      <div id="shadow"/>
      <svg height={42}><rect width={42} height={42} data-hint-heading="用量" data-hint-rows='[["Token","234,567"]]' /></svg>
    </>);
  `},
});
const browser = await chromium.launch({channel:'msedge',headless:true});
try {
  const page = await browser.newPage({viewport:{width:348,height:202}});
  const errors = [];
  page.on('pageerror', e=>errors.push(e.message));
  await page.setContent('<!doctype html><html data-theme="fluent"><body><div id="app" style="height:1080px"></div></body></html>');
  for (const f of ['style','hints','fluent','night']) await page.addStyleTag({path:'src/'+f+'.css'});
  await page.addScriptTag({content:js.outputFiles[0].text});
  page.setDefaultTimeout(3000);
  const tip = page.getByRole('tooltip');
  const absent = ()=>tip.waitFor({state:'hidden'});
  async function check(expected) {
    await tip.filter({hasText:expected}).waitFor();
    assert.equal(await tip.count(),1);
    assert(await tip.evaluate(el=>{
      const a=el.getBoundingClientRect();
      return a.left>=0 && a.top>=0 && a.bottom<=innerHeight && a.right<=innerWidth;
    }));
  }
  await page.getByText('操作',{exact:true}).waitFor();
  // Let the initial viewport resize finish before keyboard navigation.
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  await page.keyboard.press('Tab');
  await check('工具提示');
  await page.keyboard.press('Escape');
  await absent();
  await page.getByText('禁用',{exact:true}).hover();
  await check('禁用原因');
  const date=page.getByText('日期',{exact:true});
  await date.hover();
  // Auto-scroll may arrive after pointerover. The new target is still hovered.
  await page.evaluate(()=>document.dispatchEvent(new Event('scroll')));
  await check('剩余 10 天');
  await date.evaluate(el=>el.dataset.hintRows='[["状态","已刷新"]]');
  await check('已刷新');
  await page.mouse.wheel(0,8);
  await absent();
  await page.evaluate(()=>document.documentElement.dataset.theme='night');
  await page.locator('rect').hover();
  await check('234,567');
  await page.locator('rect').evaluate(el=>el.remove());
  await absent();
  await page.evaluate(()=>document.querySelector('dialog').showModal());
  await page.getByText('弹窗内操作').hover();
  await check('弹窗说明');
  await page.keyboard.press('Escape');
  await absent();
  assert(await page.locator('dialog').isVisible());
  await page.keyboard.press('Escape');
  await page.evaluate(()=>{
    const root=document.getElementById('shadow').attachShadow({mode:'open'});
    root.innerHTML='<button data-hint="工具">1</button><button data-hint="账号">2</button><div data-hint-host></div>';
  });
  await page.locator('#shadow button').first().hover();
  await check('工具');
  await page.locator('#shadow button').last().hover();
  await check('账号');
  await page.evaluate(()=>document.getElementById('shadow').shadowRoot.replaceChildren());
  await absent();
  await date.hover();
  await check('已刷新');
  assert.deepEqual(errors,[]);
  console.log('PASS: keyboard, disabled controls, updates, scrolling, SVG, dialog Escape, shadow transitions and removal');
} finally {
  await browser.close();
}
