/* 帮助中心：页脚所有链接的落地页，一篇一个 slug */
import { esc, $ } from '../ui.js';
import { HELP, HELP_ORDER } from '../data/help.js';

export default async function HelpView(root, params) {
  const slug = params.slug || 'flow';
  const doc = HELP[slug] || HELP.flow;
  const current = HELP[slug] ? slug : 'flow';

  /* 目录按「购物 / 配送 / 售后 / 关于」四段分组，和页脚的列一致 */
  const GROUPS = [
    { h: '购物指南', keys: ['flow', 'member', 'faq'] },
    { h: '配送方式', keys: ['pickup', 'area', 'freight'] },
    { h: '售后服务', keys: ['return', 'price', 'cancel'] },
    { h: '关于我们', keys: ['nav', 'about', 'contact'] }
  ];

  root.innerHTML = `
  <div class="page">
    <div class="crumbs">
      <a href="#/">首页</a><span class="sp">/</span><span>帮助中心</span>
      <span class="sp">/</span><span>${esc(doc.title)}</span>
    </div>

    <div class="help-layout">
      <aside class="help-nav">
        ${GROUPS.map(g => `
          <div class="hn-group">
            <h4>${esc(g.h)}</h4>
            ${g.keys.map(k => `<a href="#/help/${k}" class="${k === current ? 'on' : ''}">${esc(HELP[k].title)}</a>`).join('')}
          </div>`).join('')}
      </aside>

      <article class="help-doc">
        <h1>${esc(doc.title)}</h1>
        <p class="help-intro">${esc(doc.intro)}</p>
        ${doc.sections.map(s => `
          <section class="help-sec">
            <h2>${esc(s.h)}</h2>
            ${s.links
              ? `<div class="help-links">${s.links.map(([text, href]) =>
                  `<a href="${href}">${esc(text)}</a>`).join('')}</div>`
              : `<ul>${(s.items || []).map(i => `<li>${esc(i)}</li>`).join('')}</ul>`}
          </section>`).join('')}
        <p class="help-foot">
          没找到答案？<a href="#/help/contact">联系我们</a>，工作时间内 5 分钟响应。
        </p>
      </article>
    </div>
  </div>`;

  /* 移动端目录是横向条，切换后回到顶部，避免停在半篇文章中间 */
  $('.help-nav', root)?.addEventListener('click', e => {
    if (e.target.closest('a') && window.matchMedia('(max-width: 768px)').matches) {
      window.scrollTo({ top: 0 });
    }
  });

  document.title = `${doc.title} - 帮助中心 - 佳屿商城`;
}

export { HELP_ORDER };
