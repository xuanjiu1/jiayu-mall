/**
 * 验证码（图形码 + 短信码）接口级验证
 *
 * 重点不是「正常流程能走通」，而是这几条容易被忽略的性质：
 *   1. 一次性 —— 同一个码用第二次必须失败（防重放）
 *   2. 失败上限 —— 输错 N 次即作废（防穷举，4 位只有 32^4 组合）
 *   3. 挑战优先级 —— 被挑战时先验码，验证码不过就不该走密码校验
 *   4. 清零 —— 登录成功后失败计数归零，正常用户不会被长期惩罚
 *   5. 频控 —— 60 秒间隔、每日额度，且重发被拒时给出剩余秒数
 *   6. 存储位置 —— 真的在 Redis（key 前缀 jy:vc:），不是进程内 Map
 *
 * 运行：npm run test:captcha（需先启动服务）
 */
const BASE = 'http://localhost:3000';

let pass = 0;
let fail = 0;

function check(name, ok, detail = '') {
  if (ok) { pass++; console.log(`  ✓ ${name}${detail ? ' · ' + detail : ''}`); }
  else { fail++; console.log(`  ✗ ${name}${detail ? ' · ' + detail : ''}`); }
}

async function call(path, { method = 'GET', body, token } = {}) {
  const r = await fetch(BASE + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    body: body ? JSON.stringify(body) : undefined
  });
  let json = {};
  try { json = await r.json(); } catch { /* 非 JSON */ }
  return { status: r.status, headers: Object.fromEntries(r.headers), ...json };
}

/** 从 SVG 里取出答案 —— 测试专用；同时也说明自绘图形码能被脚本读取 */
const answerOf = svg => [...String(svg).matchAll(/<text[^>]*>([^<]+)<\/text>/g)].map(m => m[1]).join('');

const newCaptcha = async (scene = 'login') => {
  const r = await call(`/api/auth/captcha?scene=${scene}`);
  return { ...r, answer: answerOf(r.data?.svg || '') };
};

const login = (phone, password, extra = {}) =>
  call('/api/auth/login', { method: 'POST', body: { phone, password, ...extra } });

const sendSms = phone => call('/api/auth/sms-code', { method: 'POST', body: { phone } });
const loginSms = (phone, code) => call('/api/auth/login-sms', { method: 'POST', body: { phone, code } });

/* 专用测试手机号：每轮随机，避免上一轮残留的失败计数/60 秒锁影响下一轮 */
const rnd8 = () => String(Math.floor(Math.random() * 90000000) + 10000000);
const CHALLENGE_PHONE = '137' + rnd8();
const SMS_PHONE = '137' + rnd8();
const NEW_PHONE = '137' + rnd8();
const USER_PHONE = '137' + rnd8();      // 临时账号，用于「登录成功清零计数」
const TEST_PHONES = [CHALLENGE_PHONE, SMS_PHONE, NEW_PHONE, USER_PHONE];

/**
 * 尽力连 Redis：用于清理计数键、检查 key 命名空间；连不上就跳过。
 * 驱动以**服务端**上报的为准（/api/health/ready 的 cache.driver），
 * 而不是脚本自己的环境变量 —— 两者经常不一致（服务用 redis，脚本没带变量）。
 */
let SERVER_CACHE = { driver: 'memory', topology: 'single' };

/**
 * 尽力连 Redis：用于清理计数键、检查 key 命名空间；连不上就跳过。
 *
 * 驱动与拓扑都以**服务端上报的为准**（/api/health/ready 的 cache 字段）：
 *   - 服务用 redis、脚本没带变量  → 以前会连 6379 挂死
 *   - 服务是集群、脚本带了单机地址 → 会连到集群某个节点上，扫不全
 * 所以这里统一用 lib/redis-conn：集群模式下连接方式、扫描方式都对。
 */
async function withRedis(fn) {
  if (SERVER_CACHE.driver !== 'redis') return null;

  const conn = require('../server/lib/redis-conn');
  if (SERVER_CACHE.topology === 'cluster' && !conn.isCluster) {
    console.log('  · 提示：服务端是 Redis 集群，但脚本没带 REDIS_CLUSTER_NODES，跳过 key 检查');
    return null;
  }

  const client = conn.create();
  client.on('error', () => {});
  const prefix = process.env.REDIS_PREFIX || 'jy:';

  // 只暴露脚本需要的四个能力，屏蔽单机/集群差异
  const api = {
    prefix,
    exists: key => client.exists(key),
    pTTL: key => client.pTTL(key),
    delByPattern: async pattern => {
      let n = 0;
      await conn.scanKeys(client, pattern, async batch => { n += await conn.delKeys(client, batch); });
      return n;
    },
    countByPattern: async pattern => {
      let n = 0;
      await conn.scanKeys(client, pattern, async batch => { n += batch.length; });
      return n;
    }
  };

  try {
    await client.connect();
    return await fn(api);
  } catch (err) {
    console.log(`  · Redis 不可达（${err.message}），跳过 key 检查`);
    return null;
  } finally {
    try { await client.quit(); } catch { /* ignore */ }
  }
}

(async () => {
  /* ------------------------------ 清理上一轮 ------------------------------ */
  const health = await call('/api/health/ready');
  SERVER_CACHE = {
    driver: health.cache?.driver || 'memory',
    topology: health.cache?.topology || 'single'
  };

  const { ex, close } = require('../server/db');

  // 登录失败计数与 IP 频控会跨轮累计，不清掉会让「第 1 次失败就要求验证码」，
  // 把后面的断言全部带偏 —— 这是测试自身最难发现的一类污染。
  await withRedis(async db => {
    await db.delByPattern(`${db.prefix}vc:login:fail:*`);
    await db.delByPattern(`${db.prefix}vc:sms:ip:*`);
  });

  for (const phone of TEST_PHONES) {
    try { await ex.prepare('DELETE FROM users WHERE phone=?').run(phone); } catch { /* 有外键就跳过 */ }
  }

  console.log('\n【一】图形验证码签发');
  const c1 = await newCaptcha();
  check('接口返回成功', c1.code === 0, `HTTP ${c1.status}`);
  check('返回 id / svg / expiresIn', !!c1.data?.id && !!c1.data?.svg && c1.data?.expiresIn === 300,
    `id=${String(c1.data?.id).slice(0, 8)}… ttl=${c1.data?.expiresIn}s`);
  check('id 为 24 位十六进制', /^[0-9a-f]{24}$/.test(String(c1.data?.id)), c1.data?.id);
  check('SVG 里正好 4 个字符', c1.answer.length === 4, c1.answer);
  check('SVG 声明尺寸 132×44', /width="132"/.test(c1.data?.svg) && /height="44"/.test(c1.data?.svg));

  const c2 = await newCaptcha();
  check('两次签发的 id 不同（不可预测）', c1.data?.id !== c2.data?.id);

  console.log('\n【二】登录挑战：失败累计后升级人机校验');
  const wrongPass = 'wrong-pass-123';

  const f1 = await login(CHALLENGE_PHONE, wrongPass);
  check('第 1 次密码错误 → 400 且不要求验证码', f1.status === 400 && f1.needCaptcha === false,
    `needCaptcha=${f1.needCaptcha}`);

  const f2 = await login(CHALLENGE_PHONE, wrongPass);
  check('第 2 次仍不要求', f2.status === 400 && f2.needCaptcha === false);

  const f3 = await login(CHALLENGE_PHONE, wrongPass);
  check('第 3 次起要求验证码', f3.status === 400 && f3.needCaptcha === true,
    `needCaptcha=${f3.needCaptcha}`);

  const blocked = await login(CHALLENGE_PHONE, wrongPass);
  check('被挑战后不带验证码 → 428（先验码，不走密码校验）',
    blocked.status === 428 && blocked.needCaptcha === true, blocked.message);

  const wrongCode = await login(CHALLENGE_PHONE, wrongPass, {
    captchaId: (await newCaptcha()).data.id,
    captchaCode: 'XXXX'
  });
  check('验证码错误 → 仍 428', wrongCode.status === 428, wrongCode.message);

  const fresh = await newCaptcha();
  const passed = await login(CHALLENGE_PHONE, wrongPass, {
    captchaId: fresh.data.id,
    captchaCode: fresh.answer
  });
  check('验证码通过 → 继续走密码校验（返回 400 而不是 428）',
    passed.status === 400 && /手机号或密码错误/.test(passed.message), `${passed.status} ${passed.message}`);

  const reuse = await login(CHALLENGE_PHONE, wrongPass, {
    captchaId: fresh.data.id,
    captchaCode: fresh.answer
  });
  check('同一个验证码不能复用（一次性）', reuse.status === 428, reuse.message);

  console.log('\n【三】登录成功后失败计数清零');
  // 用临时账号而不是演示账号：每轮新建，限流 key 不与其它用例共用，
  // 否则「3 次错误 + 2 次成功」累计超过 12 次/分钟会被限流误判为失败
  const USER_PASS = 'test123456';
  await call('/api/auth/register', {
    method: 'POST',
    body: { phone: USER_PHONE, password: USER_PASS, nickname: '验证码测试' }
  });

  for (let i = 0; i < 3; i++) await login(USER_PHONE, 'wrong-pass');
  const blockedByChallenge = await login(USER_PHONE, USER_PASS);
  const wasChallenged = blockedByChallenge.status === 428;

  const userCaptcha = await newCaptcha();
  const userOk = await login(USER_PHONE, USER_PASS, {
    captchaId: userCaptcha.data.id,
    captchaCode: userCaptcha.answer
  });
  check('带正确图形码可以登录成功', userOk.code === 0 && !!userOk.data?.token,
    wasChallenged ? '（此前处于挑战状态）' : '（未进入挑战，直接成功）');

  const plain = await login(USER_PHONE, USER_PASS);
  check('登录成功后计数清零，下次无需验证码', plain.code === 0 && !!plain.data?.token);

  console.log('\n【四】短信验证码');
  const s1 = await sendSms(SMS_PHONE);
  check('发送成功并返回 6 位演示验证码', s1.code === 0 && /^\d{6}$/.test(String(s1.data?.devCode)),
    `devCode=${s1.data?.devCode} 剩余额度=${s1.data?.dailyLeft}`);
  check('返回有效期与重发间隔', s1.data?.ttl === 300 && s1.data?.interval === 60,
    `${s1.data?.ttl}s / ${s1.data?.interval}s`);

  const s2 = await sendSms(SMS_PHONE);
  check('60 秒内重发被拒 → 429', s2.status === 429, s2.message);
  check('响应带 Retry-After 头', Number(s2.headers['retry-after']) > 0, `${s2.headers['retry-after']}s`);

  const badSms = await loginSms(SMS_PHONE, '000000');
  check('短信码错误 → 400', badSms.status === 400 && /不正确|次数/.test(badSms.message), badSms.message);

  // 连续输错到作废
  let lastWrong;
  for (let i = 0; i < 4; i++) lastWrong = await loginSms(SMS_PHONE, '000000');
  check('错误 5 次后提示次数过多', /次数过多/.test(String(lastWrong.message)), lastWrong.message);

  const afterBurn = await loginSms(SMS_PHONE, s1.data.devCode);
  check('作废后即使验证码正确也不能登录', afterBurn.status === 400, afterBurn.message);

  console.log('\n【五】短信登录与自动注册');
  const n1 = await sendSms(NEW_PHONE);
  check('未注册手机号同样能发码（不泄露注册状态）', n1.code === 0 && !!n1.data?.devCode);

  const n2 = await loginSms(NEW_PHONE, n1.data.devCode);
  check('验证码登录成功', n2.code === 0 && !!n2.data?.token, n2.message);
  check('未注册手机号自动开户', n2.data?.isNew === true && n2.data?.user?.phone === NEW_PHONE);

  const n3 = await loginSms(NEW_PHONE, n1.data.devCode);
  check('同一个短信码不能重放', n3.status === 400, n3.message);

  const dbUser = await ex.prepare('SELECT id, nickname FROM users WHERE phone=?').get(NEW_PHONE);
  check('新用户已落库', !!dbUser, dbUser ? `#${dbUser.id} ${dbUser.nickname}` : '未找到');

  const me = await call('/api/auth/me', { token: n2.data.token });
  check('签发的令牌可用', me.code === 0 && me.data?.phone === NEW_PHONE);

  console.log('\n【六】存储位置');
  if (SERVER_CACHE.driver !== 'redis') {
    console.log('  · 服务端当前 CACHE_DRIVER=memory，跳过 Redis key 检查（多实例场景请用 redis 启动服务）');
  } else {
    const info = await withRedis(async db => ({
      captchaKeys: await db.countByPattern(`${db.prefix}vc:captcha:*`),
      smsExists: await db.exists(`${db.prefix}vc:sms:${SMS_PHONE}`),
      smsTtl: await db.pTTL(`${db.prefix}vc:sms:${SMS_PHONE}`)
    }));

    if (!info) {
      console.log('  · Redis 不可达，跳过 key 检查');
    } else {
      check('验证码 key 落在 jy:vc: 命名空间', info.captchaKeys > 0, `${info.captchaKeys} 个 captcha key`);
      check('短信码用后即删（exists=0，ttl=-2）',
        info.smsExists === 0 && info.smsTtl === -2,
        `exists=${info.smsExists} pttl=${info.smsTtl}`);
    }
  }

  /* -------------------------------- 清理 -------------------------------- */
  for (const phone of TEST_PHONES) {
    try { await ex.prepare('DELETE FROM users WHERE phone=?').run(phone); } catch { /* 有外键就跳过 */ }
  }
  await close();

  console.log(`\n${fail === 0 ? '✅' : '❌'} 通过 ${pass} 项，失败 ${fail} 项\n`);
  process.exit(fail === 0 ? 0 : 1);
})().catch(async err => {
  console.error('\n测试异常：', err);
  try {
    const { close } = require('../server/db');
    await close();
  } catch { /* ignore */ }
  process.exit(1);
});
