(() => {
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;

  /* 导航阴影 */
  const nav = document.getElementById('nav');
  addEventListener('scroll', () => nav.classList.toggle('scrolled', scrollY > 8), { passive: true });

  const menu = document.getElementById('menu');
  const closeMenu = () => menu.setAttribute('aria-expanded', 'false');
  menu.onclick = () => menu.setAttribute('aria-expanded', menu.getAttribute('aria-expanded') !== 'true');
  document.addEventListener('click', (e) => {
    if (!menu.contains(e.target)) closeMenu();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && menu.getAttribute('aria-expanded') === 'true') {
      closeMenu();
      menu.focus();
    }
  });

  /* 复制按钮 */
  document.querySelectorAll('.copy').forEach((btn) => {
    const old = btn.textContent;
    let timer;
    btn.addEventListener('click', async () => {
      const text = btn.dataset.text || document.getElementById(btn.dataset.target)?.innerText.trim();
      if (!text) return;
      clearTimeout(timer);
      try {
        await navigator.clipboard.writeText(text);
        btn.textContent = '✓ 已复制';
        btn.classList.add('done');
      } catch {
        btn.textContent = '复制失败';
      }
      timer = setTimeout(() => {
        btn.textContent = old;
        btn.classList.remove('done');
      }, 1400);
    });
  });

  /* 首屏安装方式切换 */
  const INST = {
    npm: { show: 'npm i -g apkpub-cli', copy: 'npm i -g apkpub-cli' },
    pnpm: { show: 'pnpm add -g apkpub-cli', copy: 'pnpm add -g apkpub-cli' },
    agent: {
      show: '复制安装提示词，发送给 Agent',
      copy: '帮我安装并配置 apkpub-cli：确认 Node.js ≥ 20，全局安装 apkpub-cli，运行 apkpub describe --json 验证可用；如果你支持 MCP，添加 stdio server（command: apkpub, args: ["mcp"]）；最后告诉我 apkpub init 和 apkpub publish 怎么用。',
    },
  };
  const instTabs = [...document.querySelectorAll('.inst-tab')];
  const instCmd = document.getElementById('instCmd');
  const instCopy = document.getElementById('instCopy');
  instTabs.forEach((t) =>
    t.addEventListener('click', () => {
      instTabs.forEach((x) => x.setAttribute('aria-selected', x === t));
      const v = INST[t.dataset.k];
      instCmd.innerHTML =
        (t.dataset.k === 'agent' ? '<span class="p">›</span> ' : '<span class="p">$</span> ') + v.show;
      instCopy.dataset.text = v.copy;
    }),
  );

  instTabs.forEach((tab, i) => {
    tab.onkeydown = (e) => {
      if (!['ArrowLeft', 'ArrowRight'].includes(e.key)) return;
      e.preventDefault();
      const next = instTabs[(i + (e.key === 'ArrowRight' ? 1 : -1) + instTabs.length) % instTabs.length];
      next.focus();
      next.click();
    };
  });

  /* 看板随滚动由倾斜放平 */
  const tiltBoard = document.querySelector('.board-wrap .board');
  if (!reduce && tiltBoard && matchMedia('(min-width: 1001px)').matches) {
    const MAX = 5;
    const onTilt = () => {
      const r = tiltBoard.getBoundingClientRect();
      // 看板顶部从视口底部升到视口 25% 处的过程中，倾角从 MAX 降到 0
      const t = Math.min(1, Math.max(0, (innerHeight - r.top) / (innerHeight * 0.75)));
      tiltBoard.style.setProperty('--tilt', (MAX * (1 - t)).toFixed(2) + 'deg');
    };
    addEventListener('scroll', onTilt, { passive: true });
    addEventListener('resize', onTilt);
    onTilt();
  }

  /* 滚动显现 */
  const io = new IntersectionObserver(
    (es) =>
      es.forEach((e) => {
        if (e.isIntersecting) {
          e.target.classList.add('in');
          io.unobserve(e.target);
        }
      }),
    { threshold: 0.15 },
  );
  document.querySelectorAll('.reveal').forEach((el) => io.observe(el));

  /* 发布链路：随滚动点亮 */
  const steps = [...document.querySelectorAll('.step')];
  const fill = document.getElementById('fill');
  const trace = document.getElementById('trace');
  const reading = document.getElementById('reading');
  let shown = -1;
  function onPipe() {
    const mark = innerHeight * 0.6;
    const ratio = scrollY / Math.max(1, document.documentElement.scrollHeight - innerHeight);
    reading.style.transform = 'scaleX(' + Math.min(1, ratio) + ')';
    let count = 0;
    let lastTop = 0;
    steps.forEach((s) => {
      const r = s.getBoundingClientRect();
      const lit = r.top + 20 < mark;
      s.classList.toggle('lit', lit);
      if (lit) {
        lastTop = s.offsetTop + 20;
        count++;
      }
    });
    count = reduce ? steps.length : Math.max(1, count);
    if (shown !== count) {
      trace.textContent = steps
        .slice(0, count)
        .map((s) => '› ' + s.dataset.log)
        .join('\n');
      shown = count;
    }
    fill.style.height = Math.max(0, lastTop - 10) + 'px';
  }
  addEventListener('scroll', onPipe, { passive: true });
  addEventListener('resize', onPipe);
  onPipe();

  /* 三种用法切换 */
  const tabs = [...document.querySelectorAll('.mode-tab')];
  function activate(name, focus) {
    tabs.forEach((t) => {
      const on = t.dataset.tab === name;
      t.setAttribute('aria-selected', on);
      t.tabIndex = on ? 0 : -1;
      if (on && focus) t.focus();
      const p = document.getElementById('p-' + t.dataset.tab);
      p.hidden = !on;
      p.classList.toggle('active', on);
    });
  }
  tabs.forEach((t, i) => {
    t.addEventListener('click', () => activate(t.dataset.tab));
    t.addEventListener('keydown', (e) => {
      const k = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[e.key];
      if (!k) return;
      e.preventDefault();
      activate(tabs[(i + k + tabs.length) % tabs.length].dataset.tab, true);
    });
  });
})();

(() => {
  const root = document.documentElement;
  const themeButton = document.getElementById('theme');
  function labelTheme() {
    themeButton.setAttribute('aria-pressed', String(root.dataset.theme === 'dark'));
  }
  labelTheme();
  themeButton.onclick = () => {
    root.dataset.theme = root.dataset.theme === 'dark' ? 'light' : 'dark';
    labelTheme();
    try {
      localStorage.setItem('apkpub-theme', root.dataset.theme);
    } catch {}
  };

  function openGuide() {
    const guide = document.getElementById(location.hash.slice(1));
    if (guide?.matches('.chan-list details')) guide.open = true;
  }
  addEventListener('hashchange', openGuide);
  document.querySelector('.network').addEventListener('click', (event) => {
    const link = event.target.closest('a');
    if (link) document.getElementById(link.hash.slice(1)).open = true;
  });
  openGuide();

  // 数据源暂不可用时保留静态链接。
  async function loadMetric(url, id, format) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(4500), referrerPolicy: 'no-referrer' });
      if (!response.ok) return;
      const value = format(await response.json());
      if (!value) return;
      const target = document.getElementById(id);
      target.textContent = value;
      target.hidden = false;
    } catch {
      /* 离线时无需更新 */
    }
  }
  loadMetric(
    'https://api.github.com/repos/ChenLiheng/apkpub-cli',
    'stars',
    (data) => Number.isInteger(data.stargazers_count) && '★ ' + data.stargazers_count,
  );
  loadMetric(
    'https://registry.npmjs.org/apkpub-cli/latest',
    'version',
    (data) => data.version && 'npm v' + data.version,
  );
})();
