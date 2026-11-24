/**
 * 收货地区数据。
 *
 * 定位精度问题：原来只有 19 个省会级城市，住在唐山、洛阳、温州这类城市时
 * 会被匹配到几百公里外的省会，用户一眼就能看出不对。
 *
 * 现在覆盖 60+ 个地级市 + 港澳台，用 Haversine 算球面距离（不是平面欧氏距离），
 * 并且在面板上直接显示「距您约 X 公里」，用户可以自己判断准不准。
 *
 * 仍然不接第三方逆地理接口：那需要 API Key，且在内网/离线环境直接不可用。
 * 地级市粒度的匹配对「收货地区」这个场景已经够用——它决定的是配送时效文案，不是路由。
 */

export const CITIES = [
  // 直辖市
  { name: '北京', lat: 39.9042, lng: 116.4074 },
  { name: '上海', lat: 31.2304, lng: 121.4737 },
  { name: '天津', lat: 39.0842, lng: 117.2000 },
  { name: '重庆', lat: 29.5630, lng: 106.5516 },

  // 华南
  { name: '广州', lat: 23.1291, lng: 113.2644 },
  { name: '深圳', lat: 22.5431, lng: 114.0579 },
  { name: '东莞', lat: 23.0207, lng: 113.7518 },
  { name: '佛山', lat: 23.0219, lng: 113.1214 },
  { name: '珠海', lat: 22.2707, lng: 113.5767 },
  { name: '中山', lat: 22.5176, lng: 113.3926 },
  { name: '惠州', lat: 23.1115, lng: 114.4162 },
  { name: '汕头', lat: 23.3540, lng: 116.6817 },
  { name: '南宁', lat: 22.8170, lng: 108.3669 },
  { name: '柳州', lat: 24.3264, lng: 109.4281 },
  { name: '桂林', lat: 25.2736, lng: 110.2900 },
  { name: '海口', lat: 20.0444, lng: 110.1999 },

  // 华东
  { name: '杭州', lat: 30.2741, lng: 120.1551 },
  { name: '宁波', lat: 29.8683, lng: 121.5440 },
  { name: '温州', lat: 27.9938, lng: 120.6994 },
  { name: '绍兴', lat: 30.0023, lng: 120.5810 },
  { name: '嘉兴', lat: 30.7522, lng: 120.7555 },
  { name: '金华', lat: 29.0784, lng: 119.6474 },
  { name: '台州', lat: 28.6564, lng: 121.4205 },
  { name: '南京', lat: 32.0603, lng: 118.7969 },
  { name: '苏州', lat: 31.2989, lng: 120.5853 },
  { name: '无锡', lat: 31.4912, lng: 120.3119 },
  { name: '常州', lat: 31.8107, lng: 119.9740 },
  { name: '南通', lat: 31.9802, lng: 120.8943 },
  { name: '徐州', lat: 34.2618, lng: 117.1850 },
  { name: '合肥', lat: 31.8206, lng: 117.2272 },
  { name: '福州', lat: 26.0745, lng: 119.2965 },
  { name: '厦门', lat: 24.4798, lng: 118.0894 },
  { name: '泉州', lat: 24.8741, lng: 118.6757 },
  { name: '南昌', lat: 28.6820, lng: 115.8579 },
  { name: '赣州', lat: 25.8310, lng: 114.9330 },
  { name: '济南', lat: 36.6512, lng: 117.1201 },
  { name: '青岛', lat: 36.0671, lng: 120.3826 },
  { name: '烟台', lat: 37.4638, lng: 121.4479 },
  { name: '潍坊', lat: 36.7069, lng: 119.1618 },
  { name: '临沂', lat: 35.1045, lng: 118.3564 },
  { name: '淄博', lat: 36.8131, lng: 118.0550 },

  // 华中
  { name: '武汉', lat: 30.5928, lng: 114.3055 },
  { name: '宜昌', lat: 30.6919, lng: 111.2865 },
  { name: '襄阳', lat: 32.0090, lng: 112.1220 },
  { name: '长沙', lat: 28.2282, lng: 112.9388 },
  { name: '株洲', lat: 27.8274, lng: 113.1340 },
  { name: '郑州', lat: 34.7466, lng: 113.6254 },
  { name: '洛阳', lat: 34.6197, lng: 112.4540 },

  // 华北
  { name: '石家庄', lat: 38.0428, lng: 114.5149 },
  { name: '唐山', lat: 39.6304, lng: 118.1802 },
  { name: '保定', lat: 38.8671, lng: 115.4646 },
  { name: '太原', lat: 37.8706, lng: 112.5489 },
  { name: '呼和浩特', lat: 40.8424, lng: 111.7490 },

  // 东北
  { name: '沈阳', lat: 41.8057, lng: 123.4315 },
  { name: '大连', lat: 38.9140, lng: 121.6147 },
  { name: '长春', lat: 43.8171, lng: 125.3235 },
  { name: '哈尔滨', lat: 45.8038, lng: 126.5350 },

  // 西南
  { name: '成都', lat: 30.5728, lng: 104.0668 },
  { name: '绵阳', lat: 31.4670, lng: 104.6796 },
  { name: '贵阳', lat: 26.6470, lng: 106.6302 },
  { name: '遵义', lat: 27.7256, lng: 106.9270 },
  { name: '昆明', lat: 25.0389, lng: 102.7183 },
  { name: '拉萨', lat: 29.6520, lng: 91.1721 },

  // 西北
  { name: '西安', lat: 34.3416, lng: 108.9398 },
  { name: '兰州', lat: 36.0611, lng: 103.8343 },
  { name: '西宁', lat: 36.6171, lng: 101.7782 },
  { name: '银川', lat: 38.4872, lng: 106.2309 },
  { name: '乌鲁木齐', lat: 43.8256, lng: 87.6168 },

  // 港澳台
  { name: '中国香港', lat: 22.3193, lng: 114.1694 },
  { name: '中国澳门', lat: 22.1987, lng: 113.5439 },
  { name: '中国台湾', lat: 25.0330, lng: 121.5654 }
];

export const DEFAULT_CITY = '中国大陆';
export const CITY_KEY = 'jy_city';

/** 两点球面距离（公里）。用 Haversine 而不是平面距离，跨纬度时误差小得多。 */
export function distanceKm(lat1, lng1, lat2, lng2) {
  const R = 6371;
  const rad = d => (d * Math.PI) / 180;
  const dLat = rad(lat2 - lat1);
  const dLng = rad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2
    + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
}

/** 找最近的城市，附带距离（公里） */
export function nearestCity(lat, lng) {
  let best = null;
  let min = Infinity;
  for (const c of CITIES) {
    const d = distanceKm(lat, lng, c.lat, c.lng);
    if (d < min) { min = d; best = c; }
  }
  return best ? { ...best, distance: Math.round(min) } : null;
}
