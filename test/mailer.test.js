/**
 * 邮件投递单测
 *
 * 起一个本地假 SMTP 服务器（net，明文，不需要 TLS），
 * 走一遍完整协议：EHLO → AUTH → MAIL FROM → RCPT TO → DATA → QUIT。
 * 这样不用真实邮箱、不联网，也能验证报文格式和协议顺序是否正确。
 */
const test = require('node:test');
const assert = require('node:assert');
const net = require('net');

const { sendMail, buildMessage, encodeHeader } = require('../server/lib/mailer');

/* ------------------------------ 纯函数部分 ------------------------------ */

test('纯 ASCII 主题不编码', () => {
  assert.equal(encodeHeader('Hello'), 'Hello');
});

test('中文主题按 RFC 2047 编码', () => {
  const enc = encodeHeader('验证码 123456');
  assert.match(enc, /^=\?UTF-8\?B\?.+\?=$/);
  const b64 = enc.slice('=?UTF-8?B?'.length, -2);
  assert.equal(Buffer.from(b64, 'base64').toString('utf8'), '验证码 123456');
});

test('报文头部齐全且正文可还原', () => {
  const raw = buildMessage({
    from: '<noreply@jiayu.test>',
    to: ['a@jiayu.test', 'b@jiayu.test'],
    subject: '测试',
    text: '您的验证码是 654321',
    date: new Date('2026-11-25T00:00:00Z'),
    messageId: '<fixed@jiayu-mall>'
  });

  assert.match(raw, /^From: <noreply@jiayu\.test>/m);
  assert.match(raw, /^To: a@jiayu\.test, b@jiayu\.test$/m);
  assert.match(raw, /^Message-ID: <fixed@jiayu-mall>$/m);
  assert.match(raw, /^Content-Type: text\/plain; charset=UTF-8$/m);
  assert.match(raw, /^Content-Transfer-Encoding: base64$/m);

  const body = raw.split('\r\n\r\n')[1].replace(/\r\n/g, '');
  assert.equal(Buffer.from(body, 'base64').toString('utf8'), '您的验证码是 654321');
});

/* ------------------------------ 协议往返 ------------------------------ */

/** 假服务器：记录收到的命令，按 SMTP 约定逐条应答 */
function startFakeSmtp() {
  const log = [];
  let dataBuf = '';

  const server = net.createServer(socket => {
    socket.setEncoding('utf8');
    socket.write('220 fake-smtp ready\r\n');

    let buf = '';
    let authStep = 0;
    socket.on('data', chunk => {
      buf += chunk;

      // DATA 阶段：一直收到单独的 "." 为止
      if (socket.inData) {
        dataBuf += chunk;
        buf = '';
        if (dataBuf.includes('\r\n.\r\n')) {
          socket.inData = false;
          log.push({ cmd: 'DATA-BODY', value: dataBuf });
          dataBuf = '';
          socket.write('250 queued\r\n');
        }
        return;
      }

      let idx;
      while ((idx = buf.indexOf('\r\n')) >= 0) {
        const line = buf.slice(0, idx);
        buf = buf.slice(idx + 2);
        log.push({ cmd: line, value: '' });

        // 认证分两步：先收 base64(用户名)，再收 base64(密码)，第二步之后才允许投递
        if (/^EHLO/i.test(line)) socket.write('250-fake\r\n250 AUTH LOGIN\r\n');
        else if (/^AUTH LOGIN/i.test(line)) { authStep = 1; socket.write('334 VXNlcm5hbWU6\r\n'); }
        else if (authStep === 1) { authStep = 2; socket.write('334 UGFzc3dvcmQ6\r\n'); }
        else if (authStep === 2) { authStep = 0; socket.write('235 ok\r\n'); }
        else if (/^MAIL FROM/i.test(line)) socket.write('250 ok\r\n');
        else if (/^RCPT TO/i.test(line)) socket.write('250 ok\r\n');
        else if (/^DATA/i.test(line)) { socket.inData = true; socket.write('354 go ahead\r\n'); }
        else if (/^QUIT/i.test(line)) { socket.write('221 bye\r\n'); socket.end(); }
        else socket.write('250 ok\r\n');
      }
    });
  });

  return new Promise(resolve => {
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, port: server.address().port, log });
    });
  });
}

test('完整 SMTP 往返：认证、信封、正文都正确', async () => {
  const { server, port, log } = await startFakeSmtp();
  try {
    const r = await sendMail(
      { host: '127.0.0.1', port, secure: false, user: 'demo@jiayu.test', pass: 'secret', from: 'demo@jiayu.test' },
      { to: ['me@jiayu.test'], subject: '【佳屿商城】验证码 123456', text: '您的验证码是 123456，5 分钟内有效。' }
    );

    assert.deepEqual(r.to, ['me@jiayu.test']);

    const cmds = log.map(x => x.cmd);
    assert.ok(cmds.some(c => /^EHLO /.test(c)), '应先发 EHLO');
    assert.ok(cmds.some(c => /^AUTH LOGIN/.test(c)), '应发起认证');
    assert.ok(cmds.some(c => c === 'MAIL FROM:<demo@jiayu.test>'), 'MAIL FROM 格式不对');
    assert.ok(cmds.some(c => c === 'RCPT TO:<me@jiayu.test>'), 'RCPT TO 格式不对');

    const body = log.find(x => x.cmd === 'DATA-BODY').value;
    // 主题被编码、正文是 base64 —— 用中文原文去匹配是匹配不到的，这里验证结构
    assert.match(body, /Subject: =\?UTF-8\?B\?/);
    const payload = body.split('\r\n\r\n')[1].split('\r\n.\r\n')[0].replace(/\r\n/g, '');
    assert.equal(Buffer.from(payload, 'base64').toString('utf8'), '您的验证码是 123456，5 分钟内有效。');
  } finally {
    await new Promise(r => server.close(r));
  }
});

test('服务器拒绝收件人时抛出可读错误', async () => {
  const server = net.createServer(socket => {
    socket.setEncoding('utf8');
    socket.write('220 fake ready\r\n');
    let buf = '';
    socket.on('data', chunk => {
      buf += chunk;
      let idx;
      while ((idx = buf.indexOf('\r\n')) >= 0) {
        const line = buf.slice(0, idx);
        buf = buf.slice(idx + 2);
        if (/^EHLO/i.test(line)) socket.write('250 fake\r\n');
        else if (/^MAIL FROM/i.test(line)) socket.write('250 ok\r\n');
        else if (/^RCPT TO/i.test(line)) socket.write('550 no such user\r\n');
        else socket.write('250 ok\r\n');
      }
    });
  });

  const port = await new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
  try {
    await assert.rejects(
      () => sendMail(
        { host: '127.0.0.1', port, secure: false, from: 'a@b.test' },
        { to: 'nobody@b.test', subject: 'x', text: 'x' }
      ),
      /550/
    );
  } finally {
    await new Promise(r => server.close(r));
  }
});
