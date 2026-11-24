/**
 * 最小 SMTP 客户端 —— 只做一件事：把一段文本邮件投出去
 *
 * 为什么不用 nodemailer：
 *   1. 项目依赖一直是 express / mysql2 / redis 三个，多一个包就多一份构建期网络依赖
 *      （服务器上 npm ci 需要能连 registry，之前的构建是靠缓存过的）
 *   2. 我们只需要「纯文本 + UTF-8 + 认证」，nodemailer 的附件、HTML、模板都用不上
 *   3. 协议本身很短：EHLO →(STARTTLS)→ AUTH LOGIN → MAIL FROM → RCPT TO → DATA → QUIT
 *
 * 支持两种连接方式：
 *   secure: true  → 直接 TLS（465，QQ/163/企业邮箱常用）
 *   secure: false → 明文连上再用 STARTTLS 升级（587）
 *
 * 不支持：多收件人分开发送（会一次发全部）、附件、HTML 正文。
 * 需要这些能力时再换 nodemailer，调用点只有 deliver() 一处。
 */
const net = require('net');
const tls = require('tls');
const crypto = require('crypto');

const CRLF = '\r\n';

/* ------------------------------ 报文构造（纯函数） ------------------------------ */

/** RFC 2047 编码：主题里有中文必须转成 =?UTF-8?B?...?=，否则对方收到的是一堆问号 */
function encodeHeader(text) {
  const s = String(text || '');
  // 纯 ASCII 直接放，省得邮件客户端显示成原始编码串
  if (/^[\x20-\x7E]*$/.test(s)) return s;
  return `=?UTF-8?B?${Buffer.from(s, 'utf8').toString('base64')}?=`;
}

/** 地址里的显示名同样要编码，`"名字" <a@b.com>` 这种格式 */
function formatAddress(name, email) {
  const addr = String(email || '').trim();
  if (!name) return `<${addr}>`;
  return `${encodeHeader(name)} <${addr}>`;
}

/**
 * 生成完整邮件内容（头部 + 正文）。
 * 正文用 base64：绕开 8bit / 行长度限制（SMTP 规定一行不超过 998 字符，
 * 中文一句话就可能超，直接发会被某些服务器截断）。
 */
function buildMessage({ from, to, subject, text, date = new Date(), messageId }) {
  const toList = Array.isArray(to) ? to : [to];
  const id = messageId || `<${crypto.randomUUID()}@jiayu-mall>`;
  const body = Buffer.from(String(text || ''), 'utf8').toString('base64')
    // base64 每 76 字符折一行，符合 RFC 2045
    .replace(/(.{76})/g, `$1${CRLF}`);

  return [
    `From: ${from}`,
    `To: ${toList.join(', ')}`,
    `Subject: ${encodeHeader(subject)}`,
    `Date: ${date.toUTCString()}`,
    `Message-ID: ${id}`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    body
  ].join(CRLF);
}

/* ------------------------------ 会话（收响应） ------------------------------ */

/**
 * 把 socket 包成「发一条命令、等一个响应」的会话。
 *
 * SMTP 的响应格式：`250-xxx` 表示后面还有行，`250 xxx` 表示最后一行。
 * 所以我们只在「缓冲区以 CRLF 结尾、且最后一行是 3 位数字 + 空格」时才算收完。
 */
function createSession(socket, { timeout = 8000 } = {}) {
  let buf = '';
  let waiter = null;

  const onData = chunk => {
    buf += chunk.toString('utf8');
    tryFlush();
  };
  const onError = err => { if (waiter) { const w = waiter; waiter = null; w.reject(err); } };

  socket.setEncoding('utf8');
  socket.on('data', onData);
  socket.on('error', onError);

  function tryFlush() {
    if (!waiter || !buf.endsWith(CRLF)) return;
    const lines = buf.split(CRLF).filter(Boolean);
    const last = lines[lines.length - 1] || '';
    const m = last.match(/^(\d{3}) /);
    if (!m) return;                       // 还在多行响应中间，等下一段

    buf = '';
    const w = waiter;
    waiter = null;
    clearTimeout(w.timer);
    w.resolve({ code: Number(m[1]), lines });
  }

  function read() {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        waiter = null;
        reject(new Error('SMTP 响应超时'));
      }, timeout);
      waiter = { resolve, reject, timer };
      tryFlush();                          // 上一次可能已经多收了一段
    });
  }

  async function command(line, expect = []) {
    socket.write(line + CRLF);
    const res = await read();
    if (expect.length && !expect.includes(res.code)) {
      throw new Error(`SMTP 期望 ${expect.join('/')}，实际 ${res.code}：${res.lines.join(' | ')}`);
    }
    return res;
  }

  return { command, read, onError, socket };
}

/* ------------------------------ 主流程 ------------------------------ */

/**
 * 发一封纯文本邮件。
 * @param {{host:string,port:number,secure?:boolean,user?:string,pass?:string,from:string,helo?:string}} cfg
 * @param {{to:string|string[],subject:string,text:string}} msg
 */
async function sendMail(cfg, msg) {
  const {
    host, port = cfg.secure ? 465 : 587, secure = true,
    user, pass, from, timeout = 8000
  } = cfg;

  /*
   * EHLO 里报的域名。
   * 有些邮件服务商（163/126 尤其明显）会对不存在的域名做额外检查，
   * 所以优先用发件人自己的域名（163.com），而不是随便编一个。
   */
  const helo = cfg.helo || process.env.SMTP_HELO
    || String(from || '').split('@')[1] || 'localhost';

  if (!host) throw new Error('未配置 SMTP_HOST');
  if (!from) throw new Error('未配置发件人（SMTP_FROM 或 SMTP_USER）');

  /*
   * 网易（163/126）强制要求信封发件人 == 登录账号，否则回 553。
   * 这里提前用日志点出来，省得排查半天。
   */
  if (user && String(from).toLowerCase() !== String(user).toLowerCase()) {
    console.warn(`[mail] 发件人(${from})与登录账号(${user})不一致，网易/QQ 可能拒信（553）`);
  }

  let socket = secure
    ? tls.connect({ host, port, servername: host, rejectUnauthorized: false })
    : net.connect({ host, port });

  /*
   * 连接超时用显式定时器：
   * 用 Promise.race 那种写法时，输掉的那个计时器还会挂着，
   * 进程要等它跑完才能退出（一次发送就多 8 秒的僵尸定时器）。
   */
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error('连接 SMTP 超时'));
    }, timeout);
    const done = fn => { clearTimeout(timer); fn(); };

    socket.once(secure ? 'secureConnect' : 'connect', () => done(resolve));
    socket.once('error', err => done(() => reject(new Error(`连接 ${host}:${port} 失败：${err.message}`))));
  });

  let session = createSession(socket, { timeout });
  try {
    // ① 问候
    const banner = await session.read();
    if (banner.code !== 220) throw new Error(`SMTP 拒绝连接：${banner.lines.join(' | ')}`);

    // ② EHLO（拿到扩展列表，用来判断是否支持 STARTTLS / AUTH）
    let ehlo = await session.command(`EHLO ${helo}`, [250]);
    const caps = ehlo.lines.join('\n').toUpperCase();

    // ③ 非 465 端口通常要先 STARTTLS 再认证，否则密码是明文过网
    if (!secure && caps.includes('STARTTLS')) {
      await session.command('STARTTLS', [220]);
      socket = tls.connect({ socket, servername: host, rejectUnauthorized: false });
      await new Promise((resolve, reject) => {
        socket.once('secureConnect', resolve);
        socket.once('error', reject);
      });
      session = createSession(socket, { timeout });
      ehlo = await session.command(`EHLO ${helo}`, [250]);
    }

    // ④ 认证（没配账号就跳过，本地假服务器 / 内网中继场景用得到）
    if (user) {
      await session.command('AUTH LOGIN', [334]);
      await session.command(Buffer.from(user, 'utf8').toString('base64'), [334]);
      await session.command(Buffer.from(String(pass || ''), 'utf8').toString('base64'), [235]);
    }

    // ⑤ 信封
    await session.command(`MAIL FROM:<${from}>`, [250]);
    const toList = Array.isArray(msg.to) ? msg.to : [msg.to];
    for (const rcpt of toList) await session.command(`RCPT TO:<${rcpt}>`, [250, 251]);

    // ⑥ 正文（DATA 后以单独的 . 结束；正文里以 . 开头的行要写成 ..）
    await session.command('DATA', [354]);
    const payload = buildMessage({ from: `<${from}>`, to: toList, subject: msg.subject, text: msg.text });
    socket.write(payload.replace(/^\./gm, '..') + CRLF + '.' + CRLF);
    const done = await session.read();
    if (done.code !== 250) throw new Error(`邮件被拒收：${done.lines.join(' | ')}`);

    // ⑦ 礼貌退出，失败也不影响已经投递的结果
    try { await session.command('QUIT', [221]); } catch { /* 忽略 */ }
    return { ok: true, to: toList };
  } finally {
    socket.destroy();
  }
}

module.exports = { sendMail, buildMessage, encodeHeader, formatAddress };
