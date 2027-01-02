/* 仅演示发布状态，所有命令都只生成文本。 */
(() => {
  const byId = (id) => document.getElementById(id);
  const network = document.querySelector('.network');
  const scenario = byId('scenario');
  const apk = byId('apk');
  const play = byId('play');
  const all = byId('all');
  const result = byId('result');
  const retry = byId('retry');
  const json = byId('json');
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const brands = [
    ['huawei', '华为', 214, 'huawei.svg'],
    ['honor', '荣耀', 214, 'honor.svg'],
    ['mi', '小米', 213, 'mi.png'],
    ['oppo', 'OPPO', 214, 'oppo.svg'],
    ['vivo', 'VIVO', 212, 'vivo.svg'],
    ['yyb', '应用宝', null, 'yyb.svg'],
  ];
  const rows = brands.map(([name, label, version, logo], i) => {
    const y = 50 + (i % 3) * 120;
    const side = i < 3 ? 'left' : 'right';
    const path =
      i % 3 === 1
        ? 'M255 170H105'
        : `M240 ${y < 170 ? 138 : 202}H193Q165 ${y < 170 ? 138 : 202} 165 ${y < 170 ? 118 : 222}V${y < 170 ? 76 : 264}Q165 ${y} 139 ${y}H105`;
    byId('wires').insertAdjacentHTML(
      'beforeend',
      `<g transform="${i < 3 ? '' : 'translate(600 0) scale(-1 1)'}">
      <path class="wire" d="${path}"/><path class="pulse" d="${path}" style="--delay:-${i * 0.48}s"/>
      <rect x="125" y="${y - 4}" width="8" height="8" fill="#fc3" stroke="currentColor"/></g>`,
    );
    const icon = `<img class="brand ${name}" src="./logos/${logo}" alt="">`;
    network.insertAdjacentHTML(
      'beforeend',
      `<a class="node" href="#guide-${name}" style="${side}:0;top:${y / 3.4}%"
      title="查看${label}配置">${icon}${label}</a>`,
    );
    byId('lanes').insertAdjacentHTML(
      'beforeend',
      `<li class="lane">
      <label class="lane-name"><input type="checkbox" checked aria-label="${label}"><span class="symbol">${icon}</span>
      <strong>${label}</strong><span>${name}</span></label>
      <span class="lane-ver"></span><span class="lane-step"></span>
      <span class="bar"><i></i></span><span class="flap"></span></li>`,
    );
    const el = byId('lanes').lastElementChild;
    return {
      name,
      label,
      version,
      el,
      node: network.lastElementChild,
      wire: byId('wires').lastElementChild,
      check: el.querySelector('input'),
      bar: el.querySelector('.bar i'),
      flap: el.querySelector('.flap'),
      step: el.querySelector('.lane-step'),
      ver: el.querySelector('.lane-ver'),
    };
  });
  const selected = () => rows.filter((r) => r.check.checked);
  let timer;
  let failed;
  function paint(row, percent, text, step, style = '') {
    row.el.className = 'lane ' + style;
    row.node.className = 'node ' + style;
    row.wire.classList.toggle('stream', style === 'live');
    row.wire.classList.toggle('off', !row.check.checked);
    row.bar.style.transform = 'scaleX(' + percent / 100 + ')';
    row.flap.textContent = text;
    row.flap.className = 'flap ' + ({ ok: 'g', fail: 'r', wait: 'y', live: 'y' }[style] || '');
    row.step.textContent = step;
  }
  function lock(running) {
    for (const control of [scenario, apk, all, play, ...rows.map((r) => r.check)]) control.disabled = running;
  }
  function showJson(open) {
    result.hidden = !open;
    json.setAttribute('aria-expanded', String(open));
    json.textContent = open ? '收起 JSON' : '查看 JSON';
  }
  function configure(recover = false) {
    clearInterval(timer);
    lock(false);
    const targets = recover ? [failed] : selected();
    const names = targets.map((r) => r.name);
    const mode = recover ? 'ok' : scenario.value;
    const issue = targets.find((r) => r.name === 'oppo') || targets[0];
    all.checked = selected().length === rows.length;
    all.indeterminate = selected().length > 0 && !all.checked;
    byId('state').textContent = 'READY';
    byId('clock').textContent = '0.0s';
    byId('summary').textContent = targets.length
      ? `已选 ${targets.length} 个渠道 · 模拟正式发布，复制的命令仅预检`
      : '请至少选择一个渠道';
    play.disabled = byId('copyCmd').disabled = !targets.length;
    json.disabled = true;
    retry.hidden = true;
    showJson(false);
    result.textContent = '';
    play.textContent = '▶　开始模拟';
    const flags = recover ? ' --retry-failed "$PUBLISH_ID"' : mode === 'strict' ? ' --strict-preflight' : '';
    byId('command').textContent = names.length
      ? `apkpub publish --app com.example.app --apk ${apk.value} --channels ${names.join(',')} --parallel ${names.length} --desc "修复启动闪退"${flags} --dry-run`
      : '请勾选渠道';
    for (const r of rows) {
      if (recover && r !== failed) continue;
      r.ver.textContent = r.version ? `${mode === 'version' ? 215 : r.version} → 215` : '服务端校验';
      paint(r, 0, r.check.checked ? '待发布' : '未选择', '—', r.check.checked ? '' : 'off');
    }
    return { targets, mode, issue };
  }

  function run(recover = false) {
    const { targets, mode, issue } = configure(recover);
    lock(true);
    play.textContent = '模拟中…';
    const start = performance.now();
    byId('state').textContent = 'PUBLISHING';
    byId('summary').textContent = recover
      ? '模拟修复后仅重试失败渠道，实际使用时请先设置原任务 PUBLISH_ID。'
      : '正在模拟发布…';
    const results = new Map();
    function tick() {
      const elapsed = performance.now() - start;
      const t = reduced.matches ? Infinity : elapsed;
      byId('clock').textContent = (elapsed / 1000).toFixed(1) + 's';
      targets.forEach((r, i) => {
        if (results.has(r)) return;
        const end = (status, text, step, extra = {}) => {
          paint(
            r,
            status === 'skipped' ? 0 : 100,
            text,
            step,
            status === 'success' ? 'ok' : status === 'skipped' ? '' : 'fail',
          );
          results.set(r, { name: r.name, label: r.label, status, ...extra });
        };
        const error = (code, message, step, retryable = false, status = 'failed') =>
          end(status, message, step, { retryable, error: { code, message, step, retryable } });
        if (t < 850) return paint(r, 12, '校验中', 'checkPackage', 'live');
        if (mode === 'strict')
          return r === issue
            ? error('INVALID_ARGUMENT', '包名不符', 'checkPackage')
            : end('skipped', '已阻断', '预检未通过', { skipReason: 'strict_preflight_blocked' });
        if (mode === 'version' && r.version) return error('VERSION_TOO_LOW', '版本过低', 'checkVersion');
        const networkRetry = mode === 'network' && r === issue;
        if (networkRetry && t >= 1900 && t < 3900)
          return paint(r, 44, `重试 ${Math.ceil((3900 - t) / 1000)}s`, '连接中断', 'wait');
        const progress = (t - 850 - (networkRetry && t >= 3900 ? 2000 : 0)) / (2350 + ((i * 371) % 1350));
        if (progress < 0.85) return paint(r, 15 + progress * 90, '上传中', 'uploading', 'live');
        if (mode === 'partial' && r === issue)
          return error('CHANNEL_UPLOAD_FAILED', '上传失败', 'uploading', true);
        if (progress < 1) return paint(r, 95, '提交中', 'submit', 'live');
        if (mode === 'unknown' && r === issue)
          return error('SUBMIT_RESULT_UNKNOWN', '待核实', 'submit', false, 'unknown');
        if (mode === 'version') return error('CHANNEL_UPLOAD_FAILED', '版本过低', '服务端拒绝');
        end('success', '已提交', networkRetry ? '重试成功' : 'done');
      });
      if (results.size !== targets.length) return;
      clearInterval(timer);
      lock(false);
      const list = targets.map((r) => results.get(r));
      const count = (status) => list.filter((r) => r.status === status).length;
      const success = count('success'),
        unknown = count('unknown'),
        skipped = count('skipped');
      const summary = {
        total: list.length,
        success,
        failed: count('failed'),
        skipped,
        ...(unknown ? { unknown } : {}),
      };
      const ok = success === list.length;
      const exit = ok ? 0 : success ? 4 : list.every((r) => r.error?.code === 'VERSION_TOO_LOW') ? 3 : 5;
      const data = { ok, dryRun: false, results: list, summary };
      if (recover) data.retryOf = 'demo-1';
      data.publishId = recover ? 'demo-2' : 'demo-1';
      result.textContent = JSON.stringify(data, null, 2);
      json.disabled = false;
      play.textContent = '↻　重新模拟';
      if (recover) {
        scenario.value = 'ok';
        for (const row of rows) {
          row.check.checked = row === issue;
          if (!row.check.checked) paint(row, 0, '未选择', '—', 'off');
        }
        all.checked = false;
        all.indeterminate = true;
      }
      byId('state').textContent = ok
        ? 'COMPLETED'
        : unknown
          ? 'UNKNOWN'
          : mode === 'strict'
            ? 'BLOCKED'
            : 'FAILED';
      const note = {
        strict: '整批未上传，请修复后重新预检',
        version: '请提高 versionCode',
        unknown: '请核实市场后台，禁止直接重发',
        network: '网络重试 1 次',
        partial: '修复后可单独重试',
        ok: recover ? '仅重试失败渠道，使用真实任务 ID 替换 $PUBLISH_ID' : '',
      };
      byId('summary').textContent = [
        `exit ${exit}`,
        `成功 ${success}`,
        `失败 ${summary.failed}`,
        skipped && `跳过 ${skipped}`,
        unknown && `未知 ${unknown}`,
        note[mode],
      ]
        .filter(Boolean)
        .join(' · ');
      failed = mode === 'partial' ? issue : null;
      retry.hidden = !failed;
    }
    timer = setInterval(tick, 80);
    tick();
  }
  all.onchange = () => {
    rows.forEach((r) => (r.check.checked = all.checked));
    configure();
  };
  for (const input of [scenario, apk, ...rows.map((r) => r.check)]) input.onchange = () => configure();
  play.onclick = () => run();
  retry.onclick = () => run(true);
  json.onclick = () => showJson(result.hidden);
  byId('reset').onclick = () => {
    scenario.selectedIndex = apk.selectedIndex = 0;
    rows.forEach((r) => (r.check.checked = true));
    configure();
  };
  configure();
})();
