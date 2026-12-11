import type { HomeSourceId, RawHomeEntityRecord } from "../types.js";
import { entityLabelText } from "./state.js";
import type { HomeLang } from "./text.js";

/** 实体命名的语言层：原始实体标签到中文控制文案。 */
export const SOURCE_LABELS: Record<HomeSourceId, { zh: string; en: string }> = {
  direct_miot: { zh: "米家", en: "Mi Home" },
  external_ha: { zh: "HA", en: "HA" },
  simulation: { zh: "演示", en: "Demo" },
};
export const HVAC_MODE_LABELS: Record<string, string> = {
  cool: "制冷",
  heat: "制热",
  dry: "除湿",
  fan_only: "送风",
  auto: "自动",
  heat_cool: "自动",
  off: "关闭",
};
const HVAC_MODE_LABELS_EN: Record<string, string> = {
  cool: "Cooling",
  heat: "Heating",
  dry: "Dry",
  fan_only: "Fan",
  auto: "Auto",
  heat_cool: "Auto",
  off: "Off",
};
export const MIOT_OPTION_TRANSLATIONS: Record<string, string> = {
  "straight wind": "直吹风",
  "natural wind": "自然风",
  sleep: "睡眠",
  auto: "自动",
  favorite: "最爱",
  manual: "手动",
  none: "关闭",
  null: "关闭",
  off: "关闭",
  on: "开启",
  close: "关闭",
  open: "开启",
  cool: "制冷",
  heat: "制热",
  dry: "除湿",
  fan: "送风",
  silent: "安静",
  basic: "标准",
  strong: "强力",
  "full speed": "超强",
  sweep: "扫地",
  mop: "拖地",
  "sweep and mop": "扫拖",
  low: "1档",
  medium: "2档",
  middle: "中档",
  high: "3档",
  hight: "高",
  custom: "自选",
  smart: "智能",
  "tap water": "自来水",
  "purified water": "纯净水",
  "cooled boiled water": "凉白开",
  "fine cook": "精煮饭",
  "quick cook": "快煮饭",
  "cook congee": "煮粥",
  congee: "煮粥",
  "keep warm": "保温",
  "user defined": "自选烹饪",
  "user define": "自定义",
  fasthost: "高火速热",
  "quick wash": "快速洗",
  "standard wash": "标准洗",
  "intensive wash": "强力洗",
  intensive: "强力洗",
  eco: "节能洗",
  "energy saving": "节能洗",
  disinfect: "消毒洗",
  disinfecting: "消毒洗",
  "self clean": "自清洁",
  drying: "单烘干",
  "baby care": "婴童洗",
  babycare: "婴童洗",
  glass: "晶柔洗",
  "pre-wash": "预冲洗",
  standard: "标准",
  soft: "柔和",
  quick: "快洗",
  "super quick": "超快洗",
  delicate: "轻柔",
  "delicate wash": "轻柔洗",
  "heavy wash": "强力洗",
  mix: "混合洗",
  wool: "羊毛",
  "down coat": "羽绒服",
  spin: "单脱水",
  "rinse and spin": "漂+脱",
  "rinse spin": "漂+脱",
  "drum clean": "筒自洁",
  "wash and dry": "洗烘",
  "quick wash dry": "快速洗烘",
  "pleased wash dry": "随心洗烘",
  shirt: "衬衣",
  bedding: "大件",
  underwear: "内衣",
  cotton: "棉麻洗",
  boiling: "高温洗",
  jacket: "冲锋衣",
  "new-clothes wash": "新衣洗",
  silk: "真丝",
  jeans: "牛仔",
  "aromatherapy wash": "香薰洗",
  synthetic: "化纤",
  sportswear: "运动衣",
  "bacteria mite removal": "除菌除螨",
  "mite removal": "除螨",
  "dry air wash": "空气洗",
  soak: "浸泡洗",
  sterilization: "除菌",
  fragrance: "香薰",
  timed: "定时烘干",
  timing: "定时烘干",
  ironing: "微干熨烫",
  "wear immediately": "即穿全干",
  store: "储藏特干",
  reading: "专注读写",
  computer: "电脑模式",
  warmth: "温馨起夜",
  leisure: "休闲放松",
  office: "办公专注",
  phone: "看手机",
  free: "自由调光",
  mymode1: "我的模式 1",
  mymode2: "我的模式 2",
  mymode3: "我的模式 3",
  mymode4: "我的模式 4",
  hospitality: "会客",
  entertainment: "娱乐氛围",
  wakeup: "唤醒",
  night: "夜灯",
  continuous: "连续除湿",
  "dry clothes": "干衣",
  "clothes drying": "干衣",
  "target humidity": "恒湿",
  common: "常用供暖",
  hydropenia: "缺水",
  "all record": "全天录制",
  "motion record": "移动录制",
  "no record": "不录制",
  "continue record": "连续录制",
  "dynamic record": "动态录制",
  "stop record": "停止录制",
  "panoramic cruise": "全景巡航",
  "fixed point cruise": "定点巡航",
  bright: "微亮",
  brightest: "常亮",
  half: "半亮",
  full: "全亮",
  "top rating": "最高风",
  top: "偏上",
  bottom: "偏下",
  "lower rating": "最低风",
  "surround the wind": "环绕风",
  upper: "上吹",
  lower: "下吹",
  "weak cold": "微冷",
  "small cold": "轻柔制冷",
  comfort: "舒适",
  "big cold": "强冷",
  "strong cold": "速冷",
  "weak heat": "微暖",
  "small heat": "轻柔制热",
  "big heat": "强暖",
  "strong heat": "速热",
  "cloud recommendation": "云端智选",
  "above 50 centigrade need unlock": "高于50°C需解锁",
  "no need unlock": "免解锁",
  "need unlock": "常驻童锁",
  "1 minute": "1分钟",
  "3 minutes": "3分钟",
  "5 minutes": "5分钟",
  "30 minutes": "30分钟",
  "60 minutes": "60分钟",
  "90 minutes": "90分钟",
  "pir mode": "感应出水",
  "interval mode": "间歇出水",
};
const MIOT_OPTION_TRANSLATIONS_EN: Record<string, string> = {
  "straight wind": "Direct airflow",
  "natural wind": "Natural breeze",
  sleep: "Sleep",
  auto: "Auto",
  favorite: "Favorite",
  manual: "Manual",
  none: "Off",
  null: "Off",
  off: "Off",
  on: "On",
  close: "Off",
  open: "On",
  cool: "Cooling",
  heat: "Heating",
  dry: "Dry",
  fan: "Fan",
  silent: "Quiet",
  basic: "Standard",
  strong: "Strong",
  "full speed": "Turbo",
  sweep: "Sweep",
  mop: "Mop",
  "sweep and mop": "Sweep & mop",
  low: "Level 1",
  medium: "Level 2",
  middle: "Medium",
  high: "Level 3",
  hight: "High",
  custom: "Custom",
  smart: "Smart",
  "tap water": "Tap water",
  "purified water": "Purified water",
  "cooled boiled water": "Cooled boiled water",
  "fine cook": "Fine cook",
  "quick cook": "Quick cook",
  "cook congee": "Congee",
  congee: "Congee",
  "keep warm": "Keep warm",
  "user defined": "Custom cook",
  "user define": "Custom",
  fasthost: "High heat",
  "quick wash": "Quick wash",
  "standard wash": "Standard wash",
  "intensive wash": "Intensive wash",
  intensive: "Intensive",
  eco: "Eco",
  "energy saving": "Energy saving",
  disinfect: "Disinfect",
  disinfecting: "Disinfect",
  "self clean": "Self-clean",
  drying: "Dry only",
  "baby care": "Baby care",
  babycare: "Baby care",
  glass: "Glass care",
  "pre-wash": "Pre-rinse",
  standard: "Standard",
  soft: "Soft",
  quick: "Quick",
  "super quick": "Super quick",
  delicate: "Delicate",
  "delicate wash": "Delicate wash",
  "heavy wash": "Heavy wash",
  mix: "Mix",
  wool: "Wool",
  "down coat": "Down jacket",
  spin: "Spin only",
  "rinse and spin": "Rinse + spin",
  "rinse spin": "Rinse + spin",
  "drum clean": "Drum clean",
  "wash and dry": "Wash & dry",
  "quick wash dry": "Quick wash & dry",
  "pleased wash dry": "Wash & dry",
  shirt: "Shirts",
  bedding: "Bedding",
  underwear: "Underwear",
  cotton: "Cotton",
  boiling: "High-temp wash",
  jacket: "Jacket",
  "new-clothes wash": "New clothes",
  silk: "Silk",
  jeans: "Denim",
  "aromatherapy wash": "Aroma wash",
  synthetic: "Synthetic",
  sportswear: "Sportswear",
  "bacteria mite removal": "Anti-mite",
  "mite removal": "Anti-mite",
  "dry air wash": "Air wash",
  soak: "Soak",
  sterilization: "Sterilize",
  fragrance: "Fragrance",
  timed: "Timed dry",
  timing: "Timed dry",
  ironing: "Light iron",
  "wear immediately": "Wear dry",
  store: "Extra dry",
  reading: "Reading",
  computer: "Computer",
  warmth: "Night comfort",
  leisure: "Leisure",
  office: "Office",
  phone: "Phone",
  free: "Free dimming",
  mymode1: "My mode 1",
  mymode2: "My mode 2",
  mymode3: "My mode 3",
  mymode4: "My mode 4",
  hospitality: "Guest",
  entertainment: "Party",
  wakeup: "Wake up",
  night: "Night light",
  continuous: "Continuous dry",
  "dry clothes": "Dry clothes",
  "clothes drying": "Dry clothes",
  "target humidity": "Target humidity",
  common: "Heating",
  hydropenia: "Low water",
  "all record": "All-day recording",
  "motion record": "Motion recording",
  "no record": "No recording",
  "continue record": "Continuous recording",
  "dynamic record": "Dynamic recording",
  "stop record": "Stop recording",
  "panoramic cruise": "Panoramic cruise",
  "fixed point cruise": "Fixed-point cruise",
  bright: "Dim",
  brightest: "Always on",
  half: "Half",
  full: "Full",
  "top rating": "Max",
  top: "Up",
  bottom: "Down",
  "lower rating": "Min",
  "surround the wind": "Surround airflow",
  upper: "Upward",
  lower: "Downward",
  "weak cold": "Mild cool",
  "small cold": "Gentle cool",
  comfort: "Comfort",
  "big cold": "Strong cool",
  "strong cold": "Fast cool",
  "weak heat": "Mild warm",
  "small heat": "Gentle heat",
  "big heat": "Strong heat",
  "strong heat": "Fast heat",
  "cloud recommendation": "Cloud pick",
  "above 50 centigrade need unlock": "Unlock above 50°C",
  "no need unlock": "No unlock",
  "need unlock": "Always locked",
  "1 minute": "1 min",
  "3 minutes": "3 min",
  "5 minutes": "5 min",
  "30 minutes": "30 min",
  "60 minutes": "60 min",
  "90 minutes": "90 min",
  "pir mode": "Motion water",
  "interval mode": "Interval water",
  自动: "Auto",
  始终开启: "Always on",
  关闭: "Off",
  开启: "On",
  扫地: "Sweep",
  拖地: "Mop",
  扫拖: "Sweep & mop",
  先扫后拖: "Sweep then mop",
  "1档水量": "Water level 1",
  "2档水量": "Water level 2",
  "3档水量": "Water level 3",
  精煮饭: "Fine cook",
  快煮饭: "Quick cook",
  煮粥: "Congee",
  煲汤: "Soup",
  热饭: "Reheat",
  保温: "Keep warm",
  智能: "Smart",
  标准洗: "Standard wash",
  强力洗: "Intensive wash",
  正在充电: "Charging",
  充电中: "Charging",
  未充电: "Not charging",
  正在回充: "Returning to dock",
  回充中: "Returning to dock",
  已充满: "Fully charged",
  充电完成: "Fully charged",
  高: "High",
  中: "Medium",
  低: "Low",
};
function translateOptionLabelEn(trimmed: string, lower: string, contextHint: string): string {
  const levelMatch = /^level\s*(\d+)$/i.exec(trimmed);
  if (levelMatch) {
    return levelMatch[1] === "0" ? "Auto" : `Level ${levelMatch[1]}`;
  }
  if (/image[_-\s]*rollover|翻转|旋转/i.test(contextHint)) {
    if (trimmed === "0" || trimmed === "0°") return "Normal (0°)";
    if (trimmed === "180" || trimmed === "180°") return "Flipped (180°)";
  }
  if (/spin[_-\s]*speed|脱水转速/i.test(contextHint) && /^\d+$/.test(trimmed)) {
    return trimmed === "0" ? "No spin" : `${trimmed} rpm`;
  }
  if (/target[_-\s]*temperature|洗涤温度/i.test(contextHint) && /^\d+$/.test(trimmed)) {
    return trimmed === "0" ? "Room temp" : `${trimmed}°C`;
  }
  if (/alarm[_-\s]*interval|报警间隔/i.test(contextHint) && /^\d+$/.test(trimmed)) {
    return trimmed === "0" ? "No interval" : `${trimmed} min`;
  }
  if (/out[_-\s]*water[_-\s]*time|出水时长|出水量/i.test(contextHint)) {
    if (lower === "unlimited") return "Unlimited";
    if (/^\d+$/.test(trimmed)) return `${trimmed}s`;
  }
  if (/angle|角度/i.test(contextHint) && /^\d+$/.test(trimmed)) {
    return `${trimmed}°`;
  }
  if (/camera|监控|sensitivity|灵敏度|brightness|屏幕亮度|water[_-\s]*level|水位/i.test(contextHint)) {
    if (lower === "low") return "Low";
    if (lower === "medium" || lower === "middle") return "Medium";
    if (lower === "high" || lower === "hight") return "High";
  }
  if (/washer|洗衣/i.test(contextHint) && lower === "dry") {
    return "Dry only";
  }
  if (/dishwasher|洗碗/i.test(contextHint) && lower === "basic") {
    return "Standard wash";
  }
  if (/dishwasher|洗碗/i.test(contextHint) && lower === "smart") {
    return "Smart wash";
  }
  if (/washer|洗衣/i.test(contextHint) && lower === "smart" && !/drying|烘干/i.test(contextHint)) {
    return "Smart wash";
  }
  if (/light|desk_lamp|scene|光模式/i.test(contextHint) && /^\d+$/.test(trimmed)) {
    return trimmed === "0" ? "Default" : `Scene ${trimmed}`;
  }
  if (MIOT_OPTION_TRANSLATIONS_EN[lower]) {
    if (lower === "sleep" && /fan|风扇/i.test(contextHint)) return "Sleep breeze";
    return MIOT_OPTION_TRANSLATIONS_EN[lower]!;
  }
  if (HVAC_MODE_LABELS_EN[lower]) {
    return HVAC_MODE_LABELS_EN[lower]!;
  }
  return trimmed;
}
export function translateOptionLabel(
  raw: string,
  contextHint = "",
  lang: HomeLang = "zh-CN",
): string {
  if (lang === "en-US") return translateOptionLabelEn(String(raw).trim(), String(raw).trim().toLowerCase(), contextHint);
  return translateOptionLabelZh(raw, contextHint);
}
function translateOptionLabelZh(raw: string, contextHint = ""): string {
  const trimmed = String(raw).trim();
  if (!trimmed) return trimmed;
  const lower = trimmed.toLowerCase();
  const levelMatch = /^level\s*(\d+)$/i.exec(trimmed);
  if (levelMatch) {
    return levelMatch[1] === "0" ? "自动" : `${levelMatch[1]}档`;
  }
  if (/image[_-\s]*rollover|翻转|旋转/i.test(contextHint)) {
    if (trimmed === "0" || trimmed === "0°") return "正常 (0°)";
    if (trimmed === "180" || trimmed === "180°") return "倒装 (180°)";
  }
  if (/spin[_-\s]*speed|脱水转速/i.test(contextHint) && /^\d+$/.test(trimmed)) {
    return trimmed === "0" ? "免脱水" : `${trimmed}转`;
  }
  if (/target[_-\s]*temperature|洗涤温度/i.test(contextHint) && /^\d+$/.test(trimmed)) {
    return trimmed === "0" ? "常温" : `${trimmed}°C`;
  }
  if (/alarm[_-\s]*interval|报警间隔/i.test(contextHint) && /^\d+$/.test(trimmed)) {
    return trimmed === "0" ? "无间隔" : `${trimmed}分钟`;
  }
  if (/out[_-\s]*water[_-\s]*time|出水时长|出水量/i.test(contextHint)) {
    if (lower === "unlimited") return "不限";
    if (/^\d+$/.test(trimmed)) return `${trimmed}秒`;
  }
  if (/angle|角度/i.test(contextHint) && /^\d+$/.test(trimmed)) {
    return `${trimmed}°`;
  }
  if (/camera|监控|sensitivity|灵敏度|brightness|屏幕亮度|water[_-\s]*level|水位/i.test(contextHint)) {
    if (lower === "low") return "低";
    if (lower === "medium" || lower === "middle") return "中";
    if (lower === "high" || lower === "hight") return "高";
  }
  if (/washer|洗衣/i.test(contextHint) && lower === "dry") {
    return "单烘干";
  }
  if (/dishwasher|洗碗/i.test(contextHint) && lower === "basic") {
    return "标准洗";
  }
  if (/dishwasher|洗碗/i.test(contextHint) && lower === "smart") {
    return "智能洗";
  }
  if (/washer|洗衣/i.test(contextHint) && lower === "smart" && !/drying|烘干/i.test(contextHint)) {
    return "智能洗";
  }
  if (/light|desk_lamp|scene|光模式/i.test(contextHint) && /^\d+$/.test(trimmed)) {
    return trimmed === "0" ? "默认" : `场景 ${trimmed}`;
  }
  if (MIOT_OPTION_TRANSLATIONS[lower]) {
    if (lower === "sleep" && /fan|风扇/i.test(contextHint)) return "睡眠风";
    return MIOT_OPTION_TRANSLATIONS[lower]!;
  }
  if (HVAC_MODE_LABELS[lower]) {
    return HVAC_MODE_LABELS[lower]!;
  }
  return trimmed;
}
const EN_SWITCH_LABELS: Record<string, string> = {
  左右摆风: "Horizontal swing",
  上下摆风: "Vertical swing",
  防直吹: "Anti-direct draft",
  睡眠模式: "Sleep mode",
  电辅热: "Aux heater",
  干燥防霉: "Dry care",
  节能: "Eco",
  负离子: "Ionizer",
  纯净水保温: "Purified water keep warm",
  自动保温: "Auto keep warm",
  除氯煮沸: "Dechlorinate",
  风冷速冷: "Rapid cool",
  延长煮沸: "Extended boil",
  童锁保护: "Child lock",
  面板指示灯: "Panel light",
  勿扰模式: "Do not disturb",
  提示音: "Beep",
  静音: "Mute",
  时间水印: "Timestamp",
  常开巡航: "Cruise",
  移动追踪: "Motion tracking",
  移动侦测: "Motion detection",
  宽动态: "WDR",
  微光全彩: "Full-color night",
  地毯增压: "Carpet boost",
  蒸汽除菌: "Steam sterilize",
  高水位洗: "High water",
  一键智洗: "One-touch wash",
  智能托管: "Smart care",
  舒适智选: "Comfort pick",
  辅助开关: "Auxiliary switch",
};
export function translateSwitchLabel(
  record: RawHomeEntityRecord,
  lang: HomeLang = "zh-CN",
): string {
  const zh = translateSwitchLabelZh(record);
  return lang === "en-US" ? EN_SWITCH_LABELS[zh] ?? zh : zh;
}
function translateSwitchLabelZh(record: RawHomeEntityRecord): string {
  const text = entityLabelText(record);
  if (/horizontal[_-\s]*swing|左右摆风|左右扫风|摇头/i.test(text)) return "左右摆风";
  if (/vertical[_-\s]*swing|上下摆风|上下扫风/i.test(text)) return "上下摆风";
  if (/un[_-\s]*straight[_-\s]*blowing|防直吹/i.test(text)) return "防直吹";
  if (/sleep[_-\s]*mode|睡眠/i.test(text)) return "睡眠模式";
  if (/heater|电辅热|辅热/i.test(text)) return "电辅热";
  if (/dryer|干燥/i.test(text)) return "干燥防霉";
  if (/\beco\b|节能/i.test(text)) return "节能";
  if (/anion|负离子/i.test(text)) return "负离子";
  if (/pure[_-\s]*water[_-\s]*keep[_-\s]*warm|纯净水.*保温/i.test(text)) return "纯净水保温";
  if (/auto[_-\s]*keep[_-\s]*warm|keep[_-\s]*warm|自动保温|延长保温|营养保温/i.test(text)) return "自动保温";
  if (/dechlorination|除氯/i.test(text)) return "除氯煮沸";
  if (/rapid[_-\s]*cooling|速冷/i.test(text)) return "风冷速冷";
  if (/over[_-\s]*boiling|延长煮沸/i.test(text)) return "延长煮沸";
  if (/physical[_-\s]*controls[_-\s]*locked|child[_-\s]*protected|child[_-\s]*lock|童锁/i.test(text)) return "童锁保护";
  if (/indicator|指示灯|led/i.test(text)) return "面板指示灯";
  if (/no[_-\s]*disturb|勿扰/i.test(text)) return "勿扰模式";
  if (/alarm|提示音|蜂鸣/i.test(text)) return "提示音";
  if (/mute|静音/i.test(text)) return "静音";
  if (/watermark|水印/i.test(text)) return "时间水印";
  if (/cruise[_-\s]*switch|巡航/i.test(text)) return "常开巡航";
  if (/motion[_-\s]*tracking|移动追踪|人形追踪/i.test(text)) return "移动追踪";
  if (/motion[_-\s]*detection|移动侦测/i.test(text)) return "移动侦测";
  if (/wdr|wide.dynamic|宽动态/i.test(text)) return "宽动态";
  if (/glimmer[_-\s]*full[_-\s]*color|微光全彩/i.test(text)) return "微光全彩";
  if (/carpet|地毯/i.test(text)) return "地毯增压";
  if (/steam[_-\s]*sterilization|蒸汽除菌|除菌/i.test(text)) return "蒸汽除菌";
  if (/high[_-\s]*water[_-\s]*switch|高水位/i.test(text)) return "高水位洗";
  if (/one[_-\s]*click[_-\s]*wash|一键智洗/i.test(text)) return "一键智洗";
  if (/ai[_-\s]*mode|灵云|智洗/i.test(text)) return "智能托管";
  if (/favorite[_-\s]*on|智选舒适/i.test(text)) return "舒适智选";
  const raw = (record.original_name ?? record.friendly_name ?? "").trim();
  const tail = raw.includes("·") ? raw.split("·").pop()!.trim() : raw;
  return tail || "辅助开关";
}
const EN_CONTROL_LABELS: Record<string, string> = {
  童锁模式: "Child lock mode",
  面板指示灯: "Panel light",
  自动息屏: "Auto screen off",
  屏幕亮度: "Screen brightness",
  摇头角度: "Swing angle",
  上下风向: "Air direction",
  制冷强度: "Cooling level",
  制热强度: "Heating level",
  智选模式: "Favorite mode",
  最爱档位: "Favorite level",
  单次出粮份数: "Portion size",
  单次出水时长: "Water duration",
  沸点温度: "Boiling point",
  出水间隔: "Water interval",
  漂洗次数: "Rinse count",
  脱水转速: "Spin speed",
  浸泡时长: "Soak time",
  洗涤时长: "Wash time",
  烘干模式: "Dry mode",
  衣干程度: "Dryness",
  烘干时长: "Dry time",
  抖散时长: "Shake time",
  目标湿度: "Target humidity",
  纯净水保温: "Purified water keep warm",
  自来水保温: "Tap water keep warm",
  保温温度: "Keep-warm temp",
  洗涤水温: "Wash temp",
  目标温度: "Target temp",
  倒计时关机: "Delay off",
  报警间隔: "Alarm interval",
  侦测灵敏度: "Detection sensitivity",
  画面翻转: "Image rotation",
  夜视模式: "Night vision",
  录制模式: "Recording mode",
  巡航模式: "Cruise mode",
  信号源: "Input source",
  拖地水量: "Mop water",
  风速档位: "Fan level",
  烹饪模式: "Cook mode",
  工作模式: "Mode",
  音量: "Volume",
};
export function translateControlLabel(
  record: RawHomeEntityRecord,
  fallback: string,
  lang: HomeLang = "zh-CN",
): string {
  const zh = translateControlLabelZh(record, fallback);
  return lang === "en-US" ? EN_CONTROL_LABELS[zh] ?? zh : zh;
}
function translateControlLabelZh(record: RawHomeEntityRecord, fallback: string): string {
  const text = entityLabelText(record);
  if (/physical.controls.locked.*mode|child.*lock.*mode/i.test(text)) return "童锁模式";
  if (/indicator.*mode|指示灯/i.test(text)) return "面板指示灯";
  if (/screen.*off.*time|auto.screen.off|息屏/i.test(text)) return "自动息屏";
  if (/brightness|屏幕亮度/i.test(text) && !/^light\./i.test(record.entity_id)) return "屏幕亮度";
  if (/horizontal[_-\s]*swing[_-\s]*included[_-\s]*angle|摇头角度|摆风角度/i.test(text)) return "摇头角度";
  if (/vertical[_-\s]*angle|上下风向|导风板/i.test(text)) return "上下风向";
  if (/cooling[_-\s]*effect|制冷体感/i.test(text)) return "制冷强度";
  if (/heating[_-\s]*effect|制热体感/i.test(text)) return "制热强度";
  if (/favorite[_-\s]*type|智选偏好/i.test(text)) return "智选模式";
  if (/favorite[_-\s]*level|最爱档位/i.test(text)) return "最爱档位";
  if (/target[_-\s]*feeding[_-\s]*measure|feeding[_-\s]*measure|出粮份数|投喂份数/i.test(text)) return "单次出粮份数";
  if (/out[_-\s]*water[_-\s]*time|出水时长|定量出水/i.test(text)) return "单次出水时长";
  if (/boiling[_-\s]*point|沸点/i.test(text)) return "沸点温度";
  if (/out[_-\s]*water[_-\s]*interval|出水间隔/i.test(text)) return "出水间隔";
  if (/rinsh[_-\s]*times|rinse[_-\s]*times|漂洗次数/i.test(text)) return "漂洗次数";
  if (/spin[_-\s]*speed|脱水转速/i.test(text)) return "脱水转速";
  if (/soak[_-\s]*time|浸泡时间|浸泡时长/i.test(text)) return "浸泡时长";
  if (/wash[_-\s]*time|洗涤时间|洗涤时长/i.test(text)) return "洗涤时长";
  if (/drying[_-\s]*level|烘干模式|烘干档位/i.test(text)) return "烘干模式";
  if (/drying[_-\s]*degree|烘干程度|衣干程度/i.test(text)) return "衣干程度";
  if (/drying[_-\s]*time|烘干时间|烘干时长/i.test(text)) return "烘干时长";
  if (/shake[_-\s]*time|抖散时间|抖散时长/i.test(text)) return "抖散时长";
  if (/target[_-\s]*humidity|目标湿度/i.test(text)) return "目标湿度";
  if (/pure[_-\s]*water[_-\s]*keep[_-\s]*warm|纯净水保温/i.test(text)) return "纯净水保温";
  if (/tap[_-\s]*water[_-\s]*keep[_-\s]*warm|自来水保温/i.test(text)) return "自来水保温";
  if (/keep[_-\s]*warm[_-\s]*temperature|保温温度/i.test(text)) return "保温温度";
  if (/target[_-\s]*temperature|目标温度|设定温度/i.test(text)) {
    return /washer|洗衣/i.test(text) ? "洗涤水温" : "目标温度";
  }
  if (/countdown[_-\s]*time|delay[_-\s]*off[_-\s]*time|延时关|倒计时/i.test(text)) return "倒计时关机";
  if (/alarm[_-\s]*interval|报警间隔/i.test(text)) return "报警间隔";
  if (/detection[_-\s]*sensitivity|灵敏度/i.test(text)) return "侦测灵敏度";
  if (/image[_-\s]*rollover|画面翻转|画面旋转/i.test(text)) return "画面翻转";
  if (/night[_-\s]*shot|夜视/i.test(text)) return "夜视模式";
  if (/recording[_-\s]*mode|录制模式|存储模式/i.test(text)) return "录制模式";
  if (/cruise[_-\s]*mode|巡航模式/i.test(text)) return "巡航模式";
  if (/tv[_-\s]*input|输入源|信号源/i.test(text)) return "信号源";
  if (/mop[_-\s]*mode|water[_-\s]*output|水量|拖地档位/i.test(text)) return "拖地水量";
  if (/fan[_-\s]*level|风速|档位/i.test(text)) return "风速档位";
  if (/cook[_-\s]*mode|烹饪模式|食谱/i.test(text)) return "烹饪模式";
  if (/\bmode\b|模式|程序|菜单/i.test(text)) return "工作模式";
  if (/volume|音量/i.test(text)) return "音量";
  return fallback;
}
export function formatConciseCardDisplayName(name: string, room: string): string {
  let out = name.trim();
  if (!out) return name;
  if (room) {
    const escapedRoom = room.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const withoutRoomPrefix = out.replace(new RegExp(`^${escapedRoom}的?\\s*`), "").trim();
    if (withoutRoomPrefix.length >= 3) {
      out = withoutRoomPrefix;
    }
    out = out.replace(new RegExp(`\\s*[（(]${escapedRoom}[）)]$`), "").trim();
  }
  out = out
    .replace(/^(客厅|大厅|书房|主卧|卧室|天台|阳台|厨房|餐厅|小鸟)的?\s+/, "")
    .replace(/^(客厅|大厅|书房|主卧|卧室|天台|阳台|厨房|餐厅)的(?=.{3,})/, "")
    .replace(/\s*[（(](客厅|大厅|书房|主卧|卧室|天台|阳台|厨房|餐厅)[）)]$/, "")
    .trim();
  return out || name;
}

/**
 * Convert Fahrenheit temperatures reported by HA (e.g. `75°F`, `77.54°F`) into Celsius (`°C`).
 */
