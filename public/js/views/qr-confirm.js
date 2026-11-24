/* 手机扫码确认页：用户在手机上打开 #/qr/<ticket> 后确认登录 */
import { api, auth } from '../api.js';
import { toast, $, esc } from '../ui.js';

export default async function QrConfirmView(root, params) {
  const ticket = params.ticket || '';
  let phase = 'checking';   // checking | need-login | ready | done | failed

  function shell(inner) {
    return `<div class="qrc-page">
      <div class="qrc-brand">
        <span class="qrc-logo">佳屿商城</span>
        <em>JIAYU MALL</em>
      </div>
      <div class="qrc-card">${inner}</div>
      <p class="qrc-foot">扫码登录由佳屿商城安全中心提供</p>
    </div>`;
  }

  function renderNeedLogin() {
    phase = 'need-login';
    const back = encodeURIComponent(`#/qr/${ticket}`);
    root.innerHTML = shell(`
      <div class="qrc-icon">🔐</div>
      <h1>请先登录</h1>
      <p class="qrc-desc">电脑端正在等待你的登录确认。<br>请先在手机上登录佳屿商城账号。</p>
      <a class="qrc-btn" href="#/login?redirect=${back}">手机号登录 / 注册</a>
      <p class="qrc-hint">登录后会自动回到本页继续确认</p>
    `);
  }

  function renderReady(user) {
    phase = 'ready';
    root.innerHTML = shell(`
      <div class="qrc-icon ok">📱</div>
      <h1>确认登录佳屿商城？</h1>
      <p class="qrc-desc">你的电脑正在请求登录，确认后将直接进入商城。</p>

      <div class="qrc-user">
        <span class="qu-avatar">${user.avatar ? `<img src="${esc(user.avatar)}" alt="">` : '👤'}</span>
        <div class="qu-meta">
          <b>${esc(user.nickname || '佳屿用户')}</b>
          <span>${esc(String(user.phone || '').replace(/^(\d{3})\d{4}(\d{4})$/, '$1****$2'))}</span>
        </div>
      </div>

      <button class="qrc-btn" id="confirmBtn">确认登录</button>
      <button class="qrc-btn ghost" id="cancelBtn">不是我操作的</button>
    `);

    $('#confirmBtn', root).addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      btn.disabled = true;
      btn.textContent = '确认中…';
      try {
        await api.qrConfirm(ticket);
        phase = 'done';
        renderDone();
      } catch (err) {
        btn.disabled = false;
        btn.textContent = '确认登录';
        toast(err.message || '确认失败，请重试', 'err');
        // 码失效了就不用再让用户点，直接给失败态
        if (/失效|过期|使用/.test(err.message || '')) renderFailed(err.message);
      }
    });

    $('#cancelBtn', root).addEventListener('click', () => {
      api.qrCancel(ticket).catch(() => {});
      renderFailed('已取消本次登录');
    });
  }

  function renderDone() {
    root.innerHTML = shell(`
      <div class="qrc-icon ok">✅</div>
      <h1>已确认登录</h1>
      <p class="qrc-desc">电脑端已登录成功，可以关闭本页面了。</p>
      <a class="qrc-btn ghost" href="#/">随便逛逛</a>
    `);
  }

  function renderFailed(message) {
    root.innerHTML = shell(`
      <div class="qrc-icon warn">⚠️</div>
      <h1>无法确认登录</h1>
      <p class="qrc-desc">${esc(message || '二维码已失效')}</p>
      <p class="qrc-hint">请回到电脑页面刷新二维码后重新扫码</p>
      <a class="qrc-btn ghost" href="#/">返回首页</a>
    `);
  }

  /* ------------------------------ 初始化 ------------------------------ */

  if (!ticket) {
    renderFailed('缺少登录凭据');
    return;
  }

  // 先探一次码的状态：已经确认过或被使用的码，没必要再让用户点一次
  try {
    const s = await api.qrStatus(ticket);
    if (s.status === 'expired' || s.status === 'invalid') {
      renderFailed('二维码已失效');
      return;
    }
    if (s.status === 'confirmed') {
      renderDone();
      return;
    }
  } catch {
    // 探测失败不阻断流程：继续走「登录 → 确认」，真有问题在确认那一步会报错
  }

  if (!auth.isLogin) {
    renderNeedLogin();
    return;
  }

  // 令牌可能已过期，确认前先校验一次，避免用户填了一堆才被踢回登录页
  try {
    const me = await api.me();
    auth.user = { ...auth.user, ...me };
    renderReady(auth.user);
  } catch {
    renderNeedLogin();
  }

  return () => { /* 本页无定时器，无需清理 */ };
}
