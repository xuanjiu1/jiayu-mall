/**
 * 优雅退出
 *
 * 为什么单独抽出来：
 *  - Windows 没有真正的 POSIX 信号，process.kill 会直接 TerminateProcess，
 *    本地无法用发信号的方式验证「有没有接住」；抽成纯逻辑后可以直接单测。
 *  - Linux / 容器部署才走 signal，这里保证逻辑正确：先停止接新连接，
 *    等在途请求跑完（server.close 回调），再关数据库，最后退出。
 *
 * 不这么做的后果：直接 kill 会打断正在提交的事务，SQLite 留下半截 WAL。
 */

/**
 * @param {object}   opts
 * @param {object}   opts.server      http.Server
 * @param {Function} opts.closeDb     关闭数据库
 * @param {Function} [opts.exit]      退出函数（测试时注入）
 * @param {Function} [opts.log]       日志函数
 * @param {number}   [opts.timeoutMs] 兜底超时，超时强制退出
 * @returns {(signal: string) => boolean} 返回 true 表示本次真正开始退出，false 表示重复调用被忽略
 */
function createShutdown({ server, closeDb, exit = code => process.exit(code), log = console.log, timeoutMs = 10000 }) {
  let closing = false;

  return function shutdown(signal) {
    if (closing) {
      log(`[server] 已经在退出中，忽略 ${signal}`);
      return false;
    }
    closing = true;
    log(`\n[server] 收到 ${signal}，正在优雅退出…`);

    // 兜底：某个请求卡死时不能无限等
    const timer = setTimeout(() => {
      log('[server] 等待超时，强制退出');
      exit(1);
    }, timeoutMs);
    if (typeof timer.unref === 'function') timer.unref();

    let finished = false;
    server.close(async err => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);

      if (err) log(`[server] 关闭监听失败：${err.message}`);

      // closeDb 可能是异步的（连接池 end()），必须 await 后再退出
      try {
        await closeDb();
        log('[server] 数据库连接池已关闭');
      } catch (e) {
        log(`[server] 关闭数据库失败：${e.message}`);
      }
      exit(0);
    });

    return true;
  };
}

/** 把信号接到 shutdown 上；Windows 额外接 SIGBREAK（Ctrl+Break） */
function attachSignals(shutdown, target = process) {
  const signals = process.platform === 'win32'
    ? ['SIGINT', 'SIGBREAK', 'SIGTERM']
    : ['SIGTERM', 'SIGINT'];
  signals.forEach(sig => target.on(sig, () => shutdown(sig)));
  return signals;
}

module.exports = { createShutdown, attachSignals };
