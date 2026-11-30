/* Zill smoke test: clicks through every feature and reports any errors.
 * How to run: open http://localhost:8765, wait for the map, open DevTools (F12) → Console,
 * paste this whole file and press Enter. After about 40 s it prints a pass/fail summary. */
(async () => {
  const errs = [], log = [];
  window.addEventListener('error', e => errs.push(String(e.message)));
  window.addEventListener('unhandledrejection', e => errs.push('promise: ' + String(e.reason)));
  const wait = (ms) => new Promise(r => setTimeout(r, ms));
  const step = async (name, fn, ms = 400) => { try { await fn(); await wait(ms); log.push(['ok', name]); } catch (e) { log.push(['FAIL', name + ': ' + e.message]); } };
  await step('enter', () => $('enter').click(), 600);
  await step('change time', () => { $('time').value = 600; update(); }, 300);
  await step('search', () => { $('search').value = 'bits'; $('search').dispatchEvent(new Event('input')); });
  await step('place card', () => showPlace(P.find(p => p.name === 'BITS Library')), 800);
  await step('nearest bus stop', () => $('pcBus').click(), 1200);
  await step('close directions', () => closeDir());
  for (const c of Object.keys(CATS)) await step('category ' + c, () => showCategory(c), 300);
  await step('close category', () => $('closeCat').click());
  await step('area menu', () => { $('areaBtn').click(); $('areaSearch').value = 'mar'; $('areaSearch').dispatchEvent(new Event('input')); $('areaList').querySelector('button')?.click(); });
  await step('route: Amity -> SZABIST', () => demoRoute(), 1500);
  await step('select fastest', () => document.querySelector('.route[data-r=fast]').click());
  await step('select shadiest', () => document.querySelector('.route[data-r=zill]').click());
  await step('swap', () => $('swap').click(), 800);
  await step('every walker profile', async () => { for (const b of document.querySelectorAll('#who button')) { b.click(); await wait(500); } }, 300);
  await step('walk it', () => walkIt(), 1500);
  await step('stop walk', () => endWalk());
  await step('route: SZABIST -> AYAT Oasis', () => demoRoute2(), 2500);
  await step('add cool stop', () => { if (!$('coolGo')) throw new Error('no cool stop offered'); $('coolGo').click(); }, 1200);
  await step('walk it via cool stop', () => walkIt(), 1000);
  await step('stop walk', () => endWalk());
  await step('remove cool stop', () => $('coolOff').click(), 800);
  for (const b of ['heat', 'map', 'sat', '3d']) await step('view ' + b, () => setBase(b), 700);
  await step('satellite truth on', () => { setBase('heat'); toggleTruth(); }, 1500);
  await step('satellite truth off', () => toggleTruth(), 800);
  await step('back to 3D', () => setBase('3d'), 600);
  await step('tree what-if', () => previewTree(55.41428, 25.12327), 4000);
  await step('save wish', () => $('treeSave').click(), 1200);
  await step('remove wish', () => removeWish(0), 500);
  await step('play the day', async () => { $('play').click(); await wait(1500); $('play').click(); }, 300);
  await step('clean up', () => { closeDir(); $('clearRecent').click(); localStorage.removeItem('zill.who'); }, 300);
  const fails = log.filter(l => l[0] !== 'ok');
  console.table(log.map(([r, n]) => ({ result: r, step: n })));
  console.log(`%cZill smoke test: ${log.length - fails.length}/${log.length} steps passed, ${errs.length} runtime errors`, `font-weight:bold;color:${fails.length || errs.length ? 'red' : 'green'}`);
  if (errs.length) console.log(errs);
})();
