/**
 * 频道落地页配置。
 *
 * 头部那排入口原来大多指向 `#/list`（全部商品）或 `#/seckill`，
 * 点进去和文案对不上——「国家补贴」进去是全部商品，「佳屿直播」进去是秒杀页。
 *
 * 这里给每个频道配独立的标题、主题色、卖点和服务承诺，
 * 页面本身复用商品网格（product-card），不另写一套列表逻辑。
 *
 * match 用类目而不是 tag：
 *   种子数据里 tag 是按商品逐个手写的，「爆款」全站只有 1 个商品，
 *   用它做筛选点进去就是空页面。类目分布均匀（每类 5 个），组合起来更稳。
 */

export const CHANNELS = {
  live: {
    slug: 'live',
    name: '佳屿直播',
    icon: '🎬',
    tone: '#ff2d55',
    slogan: '直播间同款 · 价格同步',
    desc: '主播实测过的货，直播价与页面价一致，下单后 48 小时内发出',
    badges: ['直播专享价', '48 小时发货', '7 天无理由'],
    // 服饰、美妆、食品是直播间的主力品类
    match: p => [2, 3, 4].includes(p.category)
  },

  subsidy: {
    slug: 'subsidy',
    name: '国家补贴',
    icon: '💰',
    tone: '#12a150',
    slogan: '以旧换新 · 至高补贴 20%',
    desc: '家电数码参与以旧换新，政府补贴可与平台优惠叠加使用',
    badges: ['以旧换新', '补贴叠加', '上门回收'],
    // 数码家电 + 家居日用（大件类目才符合补贴场景）
    match: p => [1, 5].includes(p.category)
  },

  biz: {
    slug: 'biz',
    name: '企业采购',
    icon: '🏢',
    tone: '#2f5bd7',
    slogan: '整箱囤货 · 开票无忧',
    desc: '办公物资、员工福利批量下单，支持对公转账与增值税专票',
    badges: ['对公转账', '专票开具', '批量优惠'],
    // 图书文娱 + 家居日用（办公耗材与场地用品）
    match: p => [8, 5].includes(p.category)
  },

  market: {
    slug: 'market',
    name: '佳屿超市',
    icon: '🛒',
    tone: '#ff6a00',
    slogan: '柴米油盐 · 满 99 包邮',
    desc: '食品生鲜与日常消耗品，本地仓发货，坏果包赔',
    badges: ['满 99 包邮', '坏果包赔', '冷链直发'],
    // 食品生鲜 + 美妆个护（超市型高频消耗品）
    match: p => [4, 3].includes(p.category)
  },

  nextday: {
    slug: 'nextday',
    name: '次日达',
    icon: '🚚',
    tone: '#7c4dff',
    slogan: '当日下单 · 次日送达',
    desc: '本地仓现货，18 点前下单当晚出库，次日送达',
    badges: ['次日送达', '本地仓发货', '超时赔付'],
    match: p => (p.tags || []).includes('次日达')
  }
};

/** 头部频道行到落地页的映射，index.html 里的 href 也按这个来 */
export const CHANNEL_LINKS = Object.fromEntries(
  Object.values(CHANNELS).map(c => [c.slug, `#/channel/${c.slug}`])
);
