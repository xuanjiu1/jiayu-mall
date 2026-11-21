/* 登录 / 注册（密码登录 · 短信验证码登录 · 自适应图形验证码） */
import { api, auth } from '../api.js';
import { toast, refreshCartBadge, $ } from '../ui.js';

export default async function LoginView(root, params, query) {
  const redirect = query.get('redirect') || '#/';
  let mode = query.get('mode') === 'register' ? 'register' : 'login';
  let way = 'password';        // password | sms
  let captchaId = '';          // 当前图形验证码的服务端 id
  let smsTimer = null;

  root.innerHTML = `
  <div class="login-wrap page-enter">
    <div class="login-hero">
      <h2>好物<span>次日达</span><br>品质生活一站购齐</h2>
      <p>8 大品类 · 40+ 精选好物 · 满 99 包邮<br>正品保障，七天无理由退换</p>
      <div class="points">
        <div>🛡️ 正品保障</div><div>⚡ 极速退款</div><div>🚚 211 限时达</div>
      </div>
    </div>

    <div class="login-card">
      <div class="login-tabs" id="loginTabs">
        <button data-mode="login" class="${mode === 'login' ? 'on' : ''}">登录</button>
        <button data-mode="register" class="${mode === 'register' ? 'on' : ''}">注册</button>
      </div>

      <div class="way-tabs" id="wayTabs" ${mode === 'login' ? '' : 'hidden'}>
        <button type="button" data-way="password" class="on">密码登录</button>
        <button type="button" data-way="sms">短信验证码登录</button>
      </div>

      <form id="authForm" autocomplete="on">
        <div class="input-wrap"><span>📱</span><input id="phone" placeholder="请输入手机号" maxlength="11" inputmode="numeric" autocomplete="username"></div>

        <div id="passwordField">
          <div class="input-wrap"><span>🔒</span><input id="password" type="password" placeholder="请输入密码（至少 6 位）" autocomplete="current-password"></div>
          <div id="extraField" ${mode === 'register' ? '' : 'hidden'}>
            <div class="input-wrap"><span>🙂</span><input id="nickname" placeholder="给自己起个昵称（选填）" maxlength="16"></div>
          </div>
        </div>

        <div class="captcha-row" id="captchaRow" hidden>
          <div class="input-wrap">
            <span>🛡️</span>
            <input id="captchaCode" placeholder="输入右侧图形验证码" maxlength="8" autocomplete="off" spellcheck="false">
          </div>
          <button type="button" class="captcha-img" id="captchaImg" title="看不清？点击换一张">
            <span class="captcha-loading">加载中…</span>
          </button>
        </div>

        <div id="smsField" hidden>
          <div class="captcha-row">
            <div class="input-wrap">
              <span>✉️</span>
              <input id="smsCode" placeholder="6 位短信验证码" maxlength="6" inputmode="numeric" autocomplete="one-time-code">
            </div>
            <button type="button" class="sms-btn" id="smsBtn">获取验证码</button>
          </div>
          <p class="field-hint" id="smsHint"></p>
        </div>

        <button class="btn btn-primary" type="submit" style="width:100%;margin-top:8px" id="submitBtn">
          ${mode === 'login' ? '登 录' : '注 册 并 登 录'}
        </button>
      </form>

      <div class="demo-tip">
        <span>演示账号</span>
        <button id="fillDemo">13800138000 / 123456</button>
        <span style="margin-left:auto">一键填入</span>
      </div>
    </div>
  </div>`;

  const submitText = () => {
    if (mode === 'register') return '注 册 并 登 录';
    return way === 'sms' ? '登 录（短信）' : '登 录';
  };

  /* ---------------------------- 验证码相关 ---------------------------- */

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

  /* ------------------------------ 交互绑定 ------------------------------ */

  $('#loginTabs', root).addEventListener('click', e => {
    const btn = e.target.closest('button[data-mode]');
    if (!btn) return;
    mode = btn.dataset.mode;
    root.querySelectorAll('#loginTabs button').forEach(b => b.classList.toggle('on', b === btn));
    $('#extraField', root).hidden = mode !== 'register';
    $('#wayTabs', root).hidden = mode === 'register';
    if (mode === 'register') setWay('password');
    $('#submitBtn', root).textContent = submitText();
    // 已经触发过登录挑战的，切到注册时换一张新图（旧图已被消费或即将过期）
    if (mode === 'register' && !$('#captchaRow', root).hidden) refreshCaptcha();
  });

  $('#wayTabs', root).addEventListener('click', e => {
    const btn = e.target.closest('button[data-way]');
    if (!btn) return;
    setWay(btn.dataset.way);
  });

  $('#captchaImg', root).addEventListener('click', refreshCaptcha);

  $('#smsBtn', root).addEventListener('click', async () => {
    const phone = $('#phone', root).value.trim();
    if (!/^1[3-9]\d{9}$/.test(phone)) return toast('请先填写正确的手机号', 'err');

    const btn = $('#smsBtn', root);
    btn.disabled = true;
    btn.textContent = '发送中…';
    try {
      const r = await api.sendSms(phone);
      startCountdown(r.interval || 60);
      // 演示环境把验证码显示出来，省得去翻服务端日志；生产环境不会下发这个字段
      if (r.devCode) {
        $('#smsHint', root).textContent = `演示环境验证码：${r.devCode}（生产环境走短信下发）`;
        $('#smsCode', root).value = r.devCode;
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

  $('#fillDemo', root).onclick = () => {
    setWay('password');
    $('#phone', root).value = '13800138000';
    $('#password', root).value = '123456';
    toast('已填入演示账号', 'ok');
  };

  const finish = (res, isNew = false) => {
    auth.token = res.token;
    auth.user = res.user;
    refreshCartBadge();
    toast(`${isNew ? '注册' : '登录'}成功，欢迎 ${res.user.nickname}`, 'ok');
    if (res.user.role === 'admin' && (!redirect || redirect === '#/' || redirect === '#/login')) {
      location.href = '/admin/';
      return;
    }
    if (res.user.role === 'merchant' && (!redirect || redirect === '#/' || redirect === '#/login')) {
      location.href = '/merchant/';
      return;
    }
    location.hash = redirect.startsWith('#') ? redirect : '#/';
  };

  $('#authForm', root).addEventListener('submit', async e => {
    e.preventDefault();
    const phone = $('#phone', root).value.trim();
    if (!/^1[3-9]\d{9}$/.test(phone)) return toast('请输入正确的手机号', 'err');

    const btn = $('#submitBtn', root);
    btn.disabled = true;
    btn.textContent = '请稍候…';

    try {
      if (mode === 'login' && way === 'sms') {
        const code = $('#smsCode', root).value.trim();
        if (!/^\d{6}$/.test(code)) throw new Error('请输入 6 位短信验证码');
        const res = await api.loginSms({ phone, code });
        finish(res, res.isNew);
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
      finish(res, mode === 'register');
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
}
