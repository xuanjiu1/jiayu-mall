/* 登录 / 注册：左侧扫码（淘宝/京东式）+ 右侧密码 / 短信 */
import { api, auth } from '../api.js';
import { toast, refreshCartBadge, $, $$, esc } from '../ui.js';

const QR_POLL_MS = 2000;       // 轮询间隔：2 秒内确认能被感知，又不会打爆接口
const QR_WARN_LEFT = 10;       // 剩余秒数低于这个值就提示「即将失效」

/**
 * 登录标识：11 位手机号，或字母开头的内部账号（如 jiayu）。
 *
 * 注册只收手机号，但种子里的运营/测试账号是字母账号，
 * 之前前端写死 /^1[3-9]\d{9}$/ 把它们全挡在门外 —— 后端能认，前端先拒了。
 */
const isPhone = v => /^1[3-9]\d{9}$/.test(v);
const isAccount = v => isPhone(v) || /^[a-zA-Z][a-zA-Z0-9_]{2,19}$/.test(v);

export default async function LoginView(root, params, query) {
  const redirect = query.get('redirect') || '#/';
  let mode = query.get('mode') === 'register' ? 'register' : 'login';
  let way = 'password';        // password | sms

  let captchaId = '';
  let smsTimer = null;

  /* 扫码相关状态 */
  let qrTicketId = '';
  let qrPollTimer = null;
  let qrCountTimer = null;
  let qrLeft = 0;
  let qrPhase = 'loading';     // loading | pending | confirmed | expired | error
  let destroyed = false;

  root.innerHTML = `
  <div class="login-page page-enter">
    <div class="login-banner">
      <div class="lb-text">
        <b>登录领限时福利</b>
        <span>新人首单立减 · 每日签到得积分</span>
      </div>
      <div class="lb-perks">
        <span>🎁 5 元无门槛红包</span>
        <span>⚡ 1 分钱抢购</span>
        <span>🏅 每日领积分</span>
      </div>
    </div>

    <div class="login-card" id="loginCard">
      <div class="login-card-head">
        <a href="#" class="lc-link" id="bizLogin">企业用户登录 ›</a>
      </div>

      <div class="login-body">
        <!-- 左：扫码 -->
        <section class="qr-side" id="qrSide">
          <h2 class="qr-title">手机扫码安全登录</h2>
          <p class="qr-sub">用手机相机扫码，在手机端确认即可登录</p>

          <div class="qr-frame" id="qrFrame">
            <div class="qr-img" id="qrImg"><div class="qr-loading">二维码加载中…</div></div>
            <div class="qr-mask" id="qrMask" hidden>
              <span class="qr-mask-icon">⌛</span>
              <b id="qrMaskText">二维码已失效</b>
              <button type="button" class="qr-refresh" id="qrRefresh">点击刷新</button>
            </div>
          </div>

          <p class="qr-tip" id="qrTip">二维码 <b id="qrLeft">--</b> 秒后失效</p>
          <button type="button" class="qr-tutorial" id="qrTutorial">怎么扫码登录？</button>
        </section>

        <div class="login-divider"></div>

        <!-- 右：账号登录 -->
        <section class="form-side">
          <div class="login-tabs" id="loginTabs">
            <button data-mode="login" class="${mode === 'login' ? 'on' : ''}">密码登录</button>
            <button data-mode="sms" class="${mode === 'login' ? '' : 'on'}" data-register="1" style="display:none">注册</button>
          </div>

          <div class="way-tabs" id="wayTabs">
            <button type="button" data-way="password" class="on">密码登录</button>
            <button type="button" data-way="sms">短信登录</button>
          </div>

          <form id="authForm" autocomplete="off" novalidate>
            <div class="lf-field">
              <span class="lf-ico">📱</span>
              <input id="phone" type="text" placeholder="手机号 / 账号" maxlength="20"
                     autocomplete="off" autocapitalize="off" spellcheck="false"
                     data-lpignore="true" data-form-type="other">
            </div>

            <div id="passwordField">
              <div class="lf-field">
                <span class="lf-ico">🔒</span>
                <input id="password" type="password" placeholder="请输入登录密码"
                       autocomplete="new-password" data-lpignore="true" data-form-type="other">
              </div>
              <div id="extraField" ${mode === 'register' ? '' : 'hidden'}>
                <div class="lf-field">
                  <span class="lf-ico">🙂</span>
                  <input id="nickname" placeholder="给自己起个昵称（选填）" maxlength="16">
                </div>
              </div>
            </div>

            <div class="captcha-row" id="captchaRow" hidden>
              <div class="lf-field">
                <span class="lf-ico">🛡️</span>
                <input id="captchaCode" placeholder="输入右侧图形验证码" maxlength="8" autocomplete="off" spellcheck="false">
              </div>
              <button type="button" class="captcha-img" id="captchaImg" title="看不清？点击换一张">
                <span class="captcha-loading">加载中…</span>
              </button>
            </div>

            <div id="smsField" hidden>
              <div class="captcha-row">
                <div class="lf-field">
                  <span class="lf-ico">✉️</span>
                  <input id="smsCode" placeholder="6 位短信验证码" maxlength="6" inputmode="numeric" autocomplete="one-time-code">
                </div>
                <button type="button" class="sms-btn" id="smsBtn">获取验证码</button>
              </div>
              <p class="field-hint" id="smsHint"></p>
            </div>

            <button class="login-submit" type="submit" id="submitBtn">
              ${mode === 'login' ? '登 录' : '注 册 并 登 录'}
            </button>
          </form>

          <div class="form-foot">
            <button type="button" class="foot-link" id="toggleMode">${mode === 'login' ? '免费注册' : '已有账号，去登录'}</button>
            <span class="foot-sep">|</span>
            <a href="#/help/contact" class="foot-link" id="forgotPwd">忘记密码</a>
          </div>

          <p class="form-agree">登录即代表同意《用户协议》与《隐私政策》</p>
        </section>
      </div>
    </div>
  </div>`;

  /* ------------------------------ 扫码区逻辑 ------------------------------ */

  /*
   * 登录框不能被浏览器「自动填好」。
   *
   * 现象：打开登录页，右侧已经写着 jiayu / 123456 —— 这个域之前登录成功过，
   * Chrome / Safari 的密码管理器按域名记下来又回填进去，autocomplete="off"
   * 对它无效。用户看到的效果就是「内部人员账号自己弹出来了」，
   * 像把测试账号写死在页面里，出现在正式环境是硬伤。
   *
   * 做法：初始 readonly（密码管理器不往只读框里写），聚焦 / 点按后解锁；
   * 挂载后和首帧再各清一次，把已经写进去的值抹掉。
   */
  let formTouched = false;
  root.addEventListener('input', () => { formTouched = true; }, true);

  function lockAutofill() {
    ['phone', 'password'].forEach(idName => {
      const el = root.querySelector(`#${idName}`);
      if (!el || document.activeElement === el) return;   // 用户正在输入就别动
      el.value = '';
      el.readOnly = true;
      const unlock = () => { el.readOnly = false; };
      el.addEventListener('focus', unlock, { once: true });
      el.addEventListener('pointerdown', unlock, { once: true });
    });
  }

  lockAutofill();
  requestAnimationFrame(lockAutofill);
  setTimeout(() => {
    if (formTouched) return;
    const p1 = root.querySelector('#phone');
    const p2 = root.querySelector('#password');
    if (p1) p1.value = '';
    if (p2) p2.value = '';
  }, 320);

  const qrImg = $('#qrImg', root);
  const qrMask = $('#qrMask', root);
  const qrMaskText = $('#qrMaskText', root);
  const qrTip = $('#qrTip', root);
  const qrLeftEl = $('#qrLeft', root);

  function stopQrTimers() {
    clearTimeout(qrPollTimer);
    clearInterval(qrCountTimer);
    qrPollTimer = null;
    qrCountTimer = null;
  }

  function showQrMask(text) {
    qrMaskText.textContent = text;
    qrMask.hidden = false;
    qrTip.hidden = true;
  }

  function hideQrMask() {
    qrMask.hidden = true;
    qrTip.hidden = false;
  }

  function tickLeft() {
    qrLeft -= 1;
    if (qrLeftEl) qrLeftEl.textContent = String(Math.max(0, qrLeft));
    if (qrLeft <= 0) {
      clearInterval(qrCountTimer);
      qrPhase = 'expired';
      showQrMask('二维码已失效');
      return;
    }
    // 快过期时把提示变色，给用户一个「该扫了」的信号
    if (qrTip) qrTip.classList.toggle('warn', qrLeft <= QR_WARN_LEFT);
  }

  async function loadQr() {
    stopQrTimers();
    qrPhase = 'loading';
    hideQrMask();
    qrImg.innerHTML = '<div class="qr-loading">二维码加载中…</div>';
    if (qrTip) qrTip.classList.remove('warn');

    try {
      const r = await api.qrTicket();
      if (destroyed) return;
      qrTicketId = r.ticket;
      // 服务端返回的就是一段 SVG，直接内联 —— 不用图片请求，也不会被缓存成旧码
      qrImg.innerHTML = r.svg;
      qrLeft = r.expiresIn || 120;
      if (qrLeftEl) qrLeftEl.textContent = String(qrLeft);
      qrPhase = 'pending';
      qrCountTimer = setInterval(tickLeft, 1000);
      pollQr();
    } catch (err) {
      if (destroyed) return;
      qrPhase = 'error';
      qrImg.innerHTML = '<div class="qr-loading">二维码加载失败</div>';
      showQrMask('二维码加载失败');
      toast(err.message || '二维码加载失败', 'err');
    }
  }

  async function pollQr() {
    if (destroyed || qrPhase !== 'pending' || !qrTicketId) return;
    try {
      const s = await api.qrStatus(qrTicketId);
      if (destroyed) return;

      if (s.status === 'confirmed') {
        qrPhase = 'confirmed';
        stopQrTimers();
        finishFromQr(s);
        return;
      }
      if (s.status === 'expired' || s.status === 'invalid') {
        qrPhase = 'expired';
        stopQrTimers();
        showQrMask('二维码已失效');
        return;
      }
    } catch {
      // 网络抖动不终止轮询：下一次 2 秒后重试即可
    }
    qrPollTimer = setTimeout(pollQr, QR_POLL_MS);
  }

  function finishFromQr(s) {
    if (!s.token || !s.user) {
      showQrMask('登录信息异常，请刷新重试');
      return;
    }
    auth.token = s.token;
    auth.user = s.user;
    refreshCartBadge();
    toast(`扫码登录成功，欢迎 ${s.user.nickname || ''}`, 'ok');
    goAfterLogin(s.user);
  }

  /**
   * 登录后去哪。
   *
   * 不再「管理员自动跳后台、商家自动跳工作台」。
   * 三端会话是各自独立的（jy_token / jy_merchant_token / jy_admin_token），
   * 在商城登录后跳过去，会立刻撞上那边的登录门 ——
   * 用户刚看到「登录成功」又被要求登录一次，只会以为登录失败。
   * 需要进后台，从页脚「管理员登录」或侧边栏入口，用对应账号登录即可。
   */
  function goAfterLogin() {
    location.hash = redirect && redirect.startsWith('#') ? redirect : '#/';
  }

  $('#qrRefresh', root).addEventListener('click', () => {
    hideQrMask();
    loadQr();
  });

  $('#qrTutorial', root).addEventListener('click', () => {
    toast('手机相机扫码 → 打开页面 → 点「确认登录」即可；手机需先登录过本站', 'ok');
  });

  $('#bizLogin', root).addEventListener('click', e => {
    e.preventDefault();
    toast('企业采购请联系 400-888-6688', 'ok');
  });

  /* ---------------------------- 账号表单逻辑 ---------------------------- */

  const submitText = () => {
    if (mode === 'register') return '注 册 并 登 录';
    return way === 'sms' ? '登 录（短信）' : '登 录';
  };

  async function refreshCaptcha() {
    const box = $('#captchaImg', root);
    if (!box) return;
    box.innerHTML = '<span class="captcha-loading">加载中…</span>';
    try {
      const c = await api.captcha(mode === 'register' ? 'register' : 'login');
      captchaId = c.id;
      // 服务端返回的就是一段 SVG，直接内联省一次图片请求
      box.innerHTML = c.svg;
      const input = $('#captchaCode', root);
      if (input) input.value = '';
    } catch (err) {
      captchaId = '';
      box.innerHTML = '<span class="captcha-loading">刷新失败</span>';
      toast(err.message, 'err');
    }
  }

  function showCaptcha() {
    const row = $('#captchaRow', root);
    if (!row || !row.hidden) return;
    row.hidden = false;
    refreshCaptcha();
  }

  function setWay(next) {
    way = next;
    root.querySelectorAll('#wayTabs button').forEach(b => b.classList.toggle('on', b.dataset.way === way));
    $('#passwordField', root).hidden = way !== 'password';
    $('#smsField', root).hidden = way !== 'sms';
    if (way === 'password') $('#smsHint', root).textContent = '';
    $('#submitBtn', root).textContent = submitText();
  }

  function startCountdown(seconds = 60) {
    const btn = $('#smsBtn', root);
    let left = Math.max(1, Number(seconds) || 60);
    btn.disabled = true;
    btn.textContent = `${left}s 后重发`;
    clearInterval(smsTimer);
    smsTimer = setInterval(() => {
      // 视图切走后 DOM 已被替换，必须停表，否则会对着不存在的按钮改文案
      if (!document.body.contains(btn)) { clearInterval(smsTimer); return; }
      left -= 1;
      if (left <= 0) {
        clearInterval(smsTimer);
        btn.disabled = false;
        btn.textContent = '重新获取';
      } else {
        btn.textContent = `${left}s 后重发`;
      }
    }, 1000);
  }

  /* 注册模式：左侧扫码换成引导文案，右侧换成注册表单 */
  function applyMode(next) {
    mode = next;
    root.querySelectorAll('#loginTabs button[data-mode]').forEach(b => {
      if (b.dataset.mode === 'sms') return;
      b.classList.toggle('on', next === 'login');
    });
    $('#extraField', root).hidden = next !== 'register';
    $('#wayTabs', root).hidden = next === 'register';
    $('#qrSide', root).hidden = next === 'register';
    $('.login-divider', root).hidden = next === 'register';
    $('#loginCard', root).classList.toggle('register-mode', next === 'register');
    $('.login-page', root).classList.toggle('register-page', next === 'register');
    $('#toggleMode', root).textContent = next === 'login' ? '免费注册' : '已有账号，去登录';
    $('#submitBtn', root).textContent = next === 'register' ? '注 册 并 登 录' : submitText();
    if (next === 'register') {
      setWay('password');
      if (!$('#captchaRow', root).hidden) refreshCaptcha();
    } else {
      loadQr();
    }
  }

  $('#loginTabs', root).addEventListener('click', e => {
    const btn = e.target.closest('button[data-mode]');
    if (!btn || btn.dataset.mode === 'sms') return;
    applyMode(btn.dataset.mode);
  });

  $('#toggleMode', root).addEventListener('click', () => {
    applyMode(mode === 'login' ? 'register' : 'login');
  });

  $('#wayTabs', root).addEventListener('click', e => {
    const btn = e.target.closest('button[data-way]');
    if (!btn) return;
    setWay(btn.dataset.way);
  });

  $('#captchaImg', root).addEventListener('click', refreshCaptcha);

  $('#forgotPwd', root).addEventListener('click', e => {
    e.preventDefault();
    location.hash = '#/help/contact';
      toast('密码找回请联系客服 400-888-6688', 'ok');
  });

  $('#smsBtn', root).addEventListener('click', async () => {
    const phone = $('#phone', root).value.trim();
    if (!isPhone(phone)) return toast('短信登录需要 11 位手机号', 'err');

    const btn = $('#smsBtn', root);
    btn.disabled = true;
    btn.textContent = '发送中…';
    try {
      const r = await api.sendSms(phone);
      startCountdown(r.interval || 60);
      /*
       * 是否回传 devCode 由服务端的 .env 开关 SMS_ECHO 决定（生产默认关闭）。
       * 拿到就显示，不再按 hostname 判断——旧写法在正式域名下永远走 else 分支，
       * 等于短信登录不可用。安全性没有下降：不开这个开关时服务端根本不回传。
       *
       * 只显示、不自动填入：验证码的意义就是让人手动确认一次。
       * 文案保持中性，就是一条正常的验证码提示；关掉 SMS_ECHO 后这段整体不出现。
       */
      if (r.devCode) {
        $('#smsHint', root).innerHTML =
          `验证码：<b>${esc(r.devCode)}</b>（${Math.round((r.ttl || 300) / 60)} 分钟内有效）`;
      } else {
        $('#smsHint', root).textContent = `验证码已发送，${Math.round((r.ttl || 300) / 60)} 分钟内有效`;
      }
      toast('验证码已发送', 'ok');
    } catch (err) {
      btn.disabled = false;
      btn.textContent = '获取验证码';
      // 被频控拦住时服务端会带上剩余秒数，直接进倒计时比让用户干点更有用
      const wait = Number(String(err.message).match(/(\d+)\s*秒/)?.[1] || 0);
      if (wait > 0) startCountdown(wait);
      toast(err.message, 'err');
    }
  });

  $('#authForm', root).addEventListener('submit', async e => {
    e.preventDefault();
    const phone = $('#phone', root).value.trim();
    // 登录可以是内部账号，注册只认手机号 —— 用户名只能由种子数据创建
    const validId = mode === 'register' ? isPhone(phone) : isAccount(phone);
    if (!validId) {
      return toast(mode === 'register' ? '注册需要使用 11 位手机号' : '请输入正确的手机号或账号', 'err');
    }

    const btn = $('#submitBtn', root);
    btn.disabled = true;
    btn.textContent = '请稍候…';

    try {
      if (mode === 'login' && way === 'sms') {
        const code = $('#smsCode', root).value.trim();
        if (!/^\d{6}$/.test(code)) throw new Error('请输入 6 位短信验证码');
        const res = await api.loginSms({ phone, code });
        auth.token = res.token;
        auth.user = res.user;
        refreshCartBadge();
        toast(`登录成功，欢迎 ${res.user.nickname}`, 'ok');
        goAfterLogin(res.user);
        return;
      }

      const password = $('#password', root).value.trim();
      if (password.length < 6) throw new Error('密码至少 6 位');
      const nickname = $('#nickname', root).value.trim();

      const body = { phone, password };
      if (mode === 'register') body.nickname = nickname;
      // 只有服务端已经要求过验证码才带上（正常登录不该多一次无谓校验）
      if (!$('#captchaRow', root).hidden) {
        body.captchaId = captchaId;
        body.captchaCode = $('#captchaCode', root).value.trim();
      }

      const res = mode === 'login' ? await api.login(body) : await api.register(body);
      auth.token = res.token;
      auth.user = res.user;
      refreshCartBadge();
      toast(`${mode === 'register' ? '注册' : '登录'}成功，欢迎 ${res.user.nickname}`, 'ok');
      goAfterLogin(res.user);
    } catch (err) {
      // 服务端说「需要人机校验」：把验证码行亮出来并换一张新图
      if (err.payload?.needCaptcha) {
        showCaptcha();
        refreshCaptcha();
      }
      toast(err.message, 'err');
      btn.disabled = false;
      btn.textContent = submitText();
    }
  });

  /* ------------------------------- 初始化 ------------------------------- */

  if (mode === 'register') {
    applyMode('register');
  } else {
    loadQr();
  }

  // 视图销毁时清理：停轮询、停倒计时、把未使用的码作废
  return () => {
    destroyed = true;
    stopQrTimers();
    clearInterval(smsTimer);
    if (qrTicketId && qrPhase === 'pending') {
      api.qrCancel(qrTicketId).catch(() => {});
    }
  };
}
