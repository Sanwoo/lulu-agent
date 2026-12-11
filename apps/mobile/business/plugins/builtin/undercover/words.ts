import type { UndercoverWordLocale } from "../../../../shared/plugin-public/undercover.js";
import { defaultCsprngInt, type RandomIntFn } from "./setup.js";

export type UndercoverWordPair = readonly [string, string];

/** 离线词库：每组两词相近但不同，可安全用于聚会。 */
export const UNDERCOVER_WORD_PAIRS: Readonly<Record<UndercoverWordLocale, readonly UndercoverWordPair[]>> = {
  "zh-CN": [
    ["可乐", "雪碧"],
    ["咖啡", "奶茶"],
    ["火锅", "麻辣烫"],
    ["地铁", "公交"],
    ["班主任", "辅导员"],
    ["钢琴", "吉他"],
    ["篮球", "排球"],
    ["电影院", "剧院"],
    ["微信", "QQ"],
    ["加班", "熬夜"],
    ["猫", "狗"],
    ["蛋糕", "面包"],
    ["洗发水", "沐浴露"],
    ["空调", "风扇"],
    ["高铁", "飞机"],
    ["宿舍", "出租屋"],
    ["演唱会", "音乐节"],
    ["剧本杀", "密室逃脱"],
    ["果茶", "气泡水"],
    ["豆浆", "牛奶"],
    ["油条", "包子"],
    ["面条", "米粉"],
    ["西瓜", "哈密瓜"],
    ["草莓", "樱桃"],
    ["薯片", "薯条"],
    ["冰淇淋", "雪糕"],
    ["咖啡馆", "茶馆"],
    ["图书馆", "自习室"],
    ["公园", "广场"],
    ["沙滩", "草原"],
    ["下雨", "下雪"],
    ["台风", "龙卷风"],
    ["手机", "平板"],
    ["耳机", "音箱"],
    ["键盘", "鼠标"],
    ["相机", "摄像机"],
    ["医生", "护士"],
    ["老师", "教授"],
    ["警察", "保安"],
    ["厨师", "服务员"],
    ["司机", "快递员"],
    ["演员", "歌手"],
    ["画家", "设计师"],
    ["作家", "记者"],
    ["程序员", "产品经理"],
    ["高考", "考研"],
    ["军训", "体育课"],
    ["寒假", "暑假"],
    ["早读", "晚自习"],
    ["食堂", "外卖"],
    ["实验室", "教室"],
    ["校服", "西装"],
    ["皮鞋", "运动鞋"],
    ["围巾", "帽子"],
    ["手表", "手链"],
    ["口红", "粉底"],
    ["牙膏", "漱口水"],
    ["毛巾", "浴巾"],
    ["枕头", "抱枕"],
    ["沙发", "床"],
    ["窗帘", "地毯"],
    ["台灯", "吊灯"],
    ["冰箱", "冰柜"],
    ["洗衣机", "烘干机"],
    ["电饭锅", "微波炉"],
    ["菜刀", "剪刀"],
    ["筷子", "勺子"],
    ["杯子", "碗"],
    ["饭盒", "便当"],
    ["超市", "便利店"],
    ["菜市场", "夜市"],
    ["快递", "外卖配送"],
    ["打车", "拼车"],
    ["自行车", "电动车"],
    ["火车", "轮船"],
    ["护照", "身份证"],
    ["行李箱", "背包"],
    ["雨伞", "雨衣"],
    ["口罩", "手套"],
    ["电影票", "演唱会票"],
    ["早高峰", "晚高峰"],
    ["工作日", "周末"],
  ],
  "en-US": [
    ["coffee", "tea"],
    ["cat", "dog"],
    ["bus", "subway"],
    ["pizza", "burger"],
    ["summer", "winter"],
    ["apple", "pear"],
    ["beach", "desert"],
    ["guitar", "violin"],
    ["basketball", "football"],
    ["movie theater", "concert hall"],
    ["book", "magazine"],
    ["phone", "tablet"],
    ["email", "text message"],
    ["hotel", "hostel"],
    ["airport", "train station"],
    ["doctor", "nurse"],
    ["teacher", "professor"],
    ["police officer", "security guard"],
    ["chef", "waiter"],
    ["driver", "pilot"],
    ["actor", "singer"],
    ["painter", "designer"],
    ["writer", "reporter"],
    ["programmer", "product manager"],
    ["exam", "quiz"],
    ["homework", "group project"],
    ["breakfast", "brunch"],
    ["lunch", "dinner"],
    ["tea", "juice"],
    ["cake", "cookie"],
    ["ice cream", "yogurt"],
    ["mountain", "hill"],
    ["river", "lake"],
    ["rain", "snow"],
    ["wind", "storm"],
    ["jacket", "coat"],
    ["sneakers", "boots"],
    ["watch", "bracelet"],
    ["lipstick", "foundation"],
    ["toothpaste", "mouthwash"],
    ["towel", "blanket"],
    ["pillow", "cushion"],
    ["sofa", "chair"],
    ["lamp", "candle"],
    ["fridge", "freezer"],
    ["oven", "microwave"],
    ["knife", "scissors"],
    ["chopsticks", "spoon"],
    ["cup", "bowl"],
    ["supermarket", "market"],
    ["taxi", "carpool"],
    ["bicycle", "scooter"],
    ["train", "ferry"],
    ["passport", "driver's license"],
    ["suitcase", "backpack"],
    ["umbrella", "raincoat"],
    ["mask", "gloves"],
    ["library", "bookstore"],
    ["park", "plaza"],
    ["concert", "festival"],
  ],
};

export function wordPairKey(pair: UndercoverWordPair): string {
  return [...pair].sort().join("\u0000");
}

export interface UndercoverWordSelection {
  readonly civilianWord: string;
  readonly undercoverWord: string;
  readonly key: string;
}

/** 选一对词并随机交换平民词与卧底词，避免固定顺序形成可记忆模式。 */
export function selectWordPair(
  locale: UndercoverWordLocale,
  randomInt: RandomIntFn = defaultCsprngInt,
  avoidKey?: string | null,
): UndercoverWordSelection {
  const deck = UNDERCOVER_WORD_PAIRS[locale];
  const index = randomInt(deck.length);
  const primary = deck[index]!;
  const pair = avoidKey && wordPairKey(primary) === avoidKey && deck.length > 1
    ? deck[(index + 1 + randomInt(deck.length - 1)) % deck.length]!
    : primary;
  const swapped = randomInt(2) === 1;
  return {
    civilianWord: swapped ? pair[1] : pair[0],
    undercoverWord: swapped ? pair[0] : pair[1],
    key: wordPairKey(pair),
  };
}

export interface WordDeckIssue {
  readonly locale: UndercoverWordLocale;
  readonly index: number;
  readonly reason: string;
}

/** 校验词库非空、两词不同、同语言无重复无序词对，并报告数量不足。 */
export function validateWordDeck(): readonly WordDeckIssue[] {
  const issues: WordDeckIssue[] = [];
  const minimum: Record<UndercoverWordLocale, number> = { "zh-CN": 80, "en-US": 40 };
  for (const locale of Object.keys(UNDERCOVER_WORD_PAIRS) as UndercoverWordLocale[]) {
    const deck = UNDERCOVER_WORD_PAIRS[locale];
    if (deck.length < minimum[locale]) {
      issues.push({ locale, index: deck.length, reason: `expected at least ${minimum[locale]} pairs, got ${deck.length}` });
    }
    const seen = new Set<string>();
    deck.forEach((pair, index) => {
      const [a, b] = pair;
      if (!a.trim() || !b.trim()) {
        issues.push({ locale, index, reason: "word pair contains an empty word" });
        return;
      }
      if (a.trim() === b.trim()) {
        issues.push({ locale, index, reason: `duplicate word "${a}"` });
        return;
      }
      const key = wordPairKey(pair);
      if (seen.has(key)) {
        issues.push({ locale, index, reason: `duplicate unordered pair "${a}" / "${b}"` });
      }
      seen.add(key);
    });
  }
  return issues;
}
