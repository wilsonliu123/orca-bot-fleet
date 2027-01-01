/**
 * Pinyin matching for the panel search box. Zero dependencies (~8 KB of data).
 *
 * Primary reading: the platform's `Intl.Collator('zh-Hans-CN')` sorts Han in
 * pinyin order, so the first character of each syllable (BOUNDS) plus a binary
 * search gives a character's reading (technique from tiny-pinyin, MIT (c) 2017
 * Creeper; table regenerated against current ICU). EXTRA adds every other
 * reading (polyphones and collation misses) for the 6,747 common Simplified and
 * Traditional characters (GB2312 level 1 + Big5 common), generated from
 * pinyin-pro. Matching is deliberately loose: any reading, any prefix.
 */

// First character (in zh pinyin collation order) of each syllable in SYLLABLES.
const BOUNDS =
  '吖哎安肮凹丷挀扳邦勹卑奔伻屄砭标憋汃冫拨峬擦偲参沧撡冊嵾噌叉芆辿伥抄俥抻阷吃充抽' +
  '出揣巛刅吹旾逴呲匆凑粗镩崔邨搓咑呆丹当刀嘚灯氐敁刁爹丁丟东吺厾偳垖吨多妸奀儿发帆' +
  '匚飞分丰仏缶夫旮侅甘冮高圪根刯工勾咕瓜拐关炗归丨埚哈烸佄夯茠诃黒拫亨叿齁乎哗怀歓' +
  '巟灰昏吙讥加戋江交阶巾坕冂丩凥姢噘军咔开刊忼尻匼肎劥空抠刳夸蒯宽匡亏坤扩垃来兰啷' +
  '捞仂雷塄厘奁良撩毟拎伶溜咙瞜噜驴娈掠抡啰妈霾嫚牤猫坆椚擝咪宀喵吀民名尛侔母拏摨囡' +
  '囔孬疒娞恁妮拈娘鸟捏囜宁妞农槈奴女奻疟挪讴妑拍萠胮抛呸喷匉丕囨剽氕姘乒钋剖仆七葜' +
  '千呛悄苆亲靑卭丘区奍炔夋呥穣娆惹人扔日戎禸邚堧桵闰捼挲毢三桒搔閪森杀筛山伤弰奢申' +
  '升尸収书刷衰闩双脽吮妁厶忪凁苏狻夊孙唆他囼坍汤夲忑熥剔天旫帖厅炵偷凸湍推吞乇屲歪' +
  '弯尢危昷翁挝乌夕虾仙乡枭楔心星凶休吁吅疶坃丫恹央幺倻一囙应哟佣优込囦曰晕帀災兂匨' +
  '傮则贼怎囎扎夈枬张佋蜇贞凧之中州朱抓专妆隹宒拙孜宗邹租钻嗺嶟嘬'

const SYLLABLES = (
  'a ai an ang ao ba bai ban bang bao bei ben beng bi bian biao bie bin bing bo ' +
  'bu ca cai can cang cao ce cen ceng cha chai chan chang chao che chen cheng ' +
  'chi chong chou chu chuai chuan chuang chui chun chuo ci cong cou cu cuan cui ' +
  'cun cuo da dai dan dang dao de deng di dian diao die ding diu dong dou du ' +
  'duan dui dun duo e en er fa fan fang fei fen feng fo fou fu ga gai gan gang ' +
  'gao ge gen geng gong gou gu gua guai guan guang gui gun guo ha hai han hang ' +
  'hao he hei hen heng hong hou hu hua huai huan huang hui hun huo ji jia jian ' +
  'jiang jiao jie jin jing jiong jiu ju juan jue jun ka kai kan kang kao ke ken ' +
  'keng kong kou ku kua kuai kuan kuang kui kun kuo la lai lan lang lao le lei ' +
  'leng li lian liang liao lie lin ling liu long lou lu lv luan lve lun luo ma ' +
  'mai man mang mao mei men meng mi mian miao mie min ming mo mou mu na nai nan ' +
  'nang nao ne nei nen ni nian niang niao nie nin ning niu nong nou nu nv nuan ' +
  'nve nuo ou pa pai pan pang pao pei pen peng pi pian piao pie pin ping po pou ' +
  'pu qi qia qian qiang qiao qie qin qing qiong qiu qu quan que qun ran rang ' +
  'rao re ren reng ri rong rou ru ruan rui run ruo sa sai san sang sao se sen ' +
  'sha shai shan shang shao she shen sheng shi shou shu shua shuai shuan shuang ' +
  'shui shun shuo si song sou su suan sui sun suo ta tai tan tang tao te teng ' +
  'ti tian tiao tie ting tong tou tu tuan tui tun tuo wa wai wan wang wei wen ' +
  'weng wo wu xi xia xian xiang xiao xie xin xing xiong xiu xu xuan xue xun ya ' +
  'yan yang yao ye yi yin ying yo yong you yu yuan yue yun za zai zan zang zao ' +
  'ze zei zen zeng zha zhai zhan zhang zhao zhe zhen zheng zhi zhong zhou zhu ' +
  'zhua zhuan zhuang zhui zhun zhuo zi zong zou zu zuan zui zun zuo'
).split(' ')

// "<char><reading>,<reading> <char><reading> ..." extra readings per character.
const EXTRA =
  '阿e 艾yi 凹wa 奥yu 扒pa 耙pa 罢pi 柏bo 扳pan ' +
  '般bo,pan 拌pan 膀pang 磅pang 蚌beng 剥bao 薄bo ' +
  '堡bu,pu 暴pu 被pi 辟bi 臂bei 边bian 扁pian ' +
  '便pian 勃bei 伯bai 泊bo 卜bu,pu 不fou 簿bo ' +
  '参shen,cen,san 仓cang 藏zang 侧ze,zhai 查zha ' +
  '差chai,ci 拆ca 掺xian,can,shan 颤zhan 长chang ' +
  '厂an,han 朝zhao 嘲zhao 车che,ju 称chen 乘sheng ' +
  '澄deng 匙chi 尺che 仇qiu 臭xiu 揣tuan,zhui ' +
  '传zhuan 幢zhuang 淳zhun 绰chao 撮zuo 大dai ' +
  '单shan,chan 掸shan 惮da 弹tan 得dei 的di 翟zhai ' +
  '底de 地di 弟ti,tui 佃tian 甸tian,sheng ' +
  '调tiao,zhou 丁zheng 侗tong 恫tong 洞tong 都du ' +
  '毒dai 读dou 度duo 兑rui,yue 蹲cun 敦dui 顿du ' +
  '囤tun 堕hui 蛾yi 恶wu 番pan 繁po 份bin 冯ping ' +
  '佛fo,bi,bo 否pi 拂bi 脯fu 盖ge,he 冈gang ' +
  '港jiang 皋gao,hao 羔gao 镐hao 戈ge 胳ga 疙yi ' +
  '革ji 蛤ge 给gei,ji 估gu 谷yu 乖guai 光guang 广an ' +
  '龟jun,qiu 柜ju 棍hun 骸hai 孩hai 海hai 夯ben 呵a ' +
  '喝ye 核hu 和huo,hu 合ge 貉mo,he 嘿mo 哼hng ' +
  '亨peng 虹jiang 红gong 唬xia 花hua 坏pei,pi ' +
  '欢huan 还hai,huan 会kuai 豁hua 稽qi 缉qi 伎qi ' +
  '祭zhai 夹ga,xia 家jie 贾gu 价jie 槛jian 见xian ' +
  '将qiang 疆qiang 降xiang 嚼jiao 侥yao 脚jue ' +
  '角jue 缴zhuo 剿chao 揭qi 桔ju 解xie 藉jie 芥gai ' +
  '劲jing 景ying 颈geng 净cheng 拘gou 咀zui 句gou ' +
  '觉jiao 浚xun 咖ga 卡qia 咯luo,ka,lo 楷jie ' +
  '扛gang 亢hang,gang 苛he 壳qiao 咳hai,ke 吭hang ' +
  '挎ku 傀gui 溃hui 括gua 蜡zha 腊xi 姥mu 烙luo ' +
  '勒lei 乐yue,yao,lao 肋le 棱ling 哩li ' +
  '俩lia,liang 潦lao 了liao 六lu 龙long 碌liu ' +
  '露lou 陆liu 率shuai 绿lu 纶guan 落la,lao 络lao ' +
  '埋mai,man 脉mo 瞒men 蔓wan 氓meng 冒mo ' +
  '么me,mo,ma,yao 没mo 糜mei 谜mei 秘bi 泌bi 谬miu ' +
  '摸mo 模mu 摩ma 抹ma 莫mu 牟mu,mou 哪nai,ne,nei ' +
  '那nei 娜nuo 南na 难nuo 淖chuo,zhuo 呢ni 内na ' +
  '能neng,nai 溺niao 捻nie 尿sui 弄long 女ru 疟yao ' +
  '哦o,e 乓pang 旁bang 胖pan 刨bao 炮bao 彭bang ' +
  '频bin 苹peng 屏bing 迫pai 埔pu 朴po,piao 曝bao ' +
  '瀑bao 期ji 栖xi 其ji 奇ji 齐ji,zi,zhai 岂kai ' +
  '契qie,xie 砌qie 掐qia 铅yan 乾gan 浅jian ' +
  '堑zan,jian 嵌kan 强jiang 抢cheng 鞘shao 俏xiao ' +
  '茄qie 且ju 亲qing 趋cu 区ou 渠ju 趣cu 圈juan ' +
  '券xuan 雀qiao 若re 洒xi 鳃xi 塞se 色shai 僧seng ' +
  '莎suo 刹cha 杉sha 裳chang 梢sao 芍que 蛇yi 摄nie ' +
  '射ye,yi 沈chen 省xing 盛cheng 石dan 拾she 什shi ' +
  '食si,yi 识zhi 适kuo 氏zhi 熟shou 属zhu 术zhu ' +
  '数shuo 衰cui 谁shui,shei 说shuo,shui,yue ' +
  '硕shi 思sai 伺si 似shi 宿xiu 隋duo 孙xun 缩su ' +
  '她jie 汤shang 倘chang 淌chang 陶yao 提di 填zhen ' +
  '跳tao 褪tun 屯zhun 驮duo 拓tuo,zhi 宛yuan 万mo ' +
  '亡wu 尾yi 蔚yu 尉yu 挝zhua 涡guo 斡guan 无mo 吾yu ' +
  '铣xian 洗xian 系ji 戏hu 虾ha 厦xia 吓he 纤qian ' +
  '县xuan 详yang 巷hang 削xiao,xue 嚣ao 校jiao ' +
  '些xie,suo 挟jia 邪ya,ye,yu,xu 泄yi 信shen ' +
  '行hang,heng 休xu 戌qu 嘘shi 许hu 畜xu 血xie 咽ye ' +
  '羊xiang 仰ang 叶xie 遗wei 疑ni 殷yan 涌chong ' +
  '俞shu 愉tou 吁yu 育yo 员yun 约yao 钥yue 咱za ' +
  '攒cuan 责zhai 择zhai 泽shi 曾zeng 扎za 喳cha ' +
  '轧zha,ga 栅shan,shi,ce 咋ze,zha 粘nian 辗nian ' +
  '崭chan 召shao 折she 这zhei 枝qi 吱zi 殖shi 峙shi ' +
  '种chong 重chong 粥yu 朱shu 著zhuo,zhe 助chu ' +
  '爪zhua 拽zhuai,ye 转zhuai 赚zuan 椎chui 追dui ' +
  '琢zhuo 着zhuo,zhao 兹ci 仔zai 综zeng 卒cu 尊zun ' +
  '柞zuo 尢you 叨tao 朮zhu 疋ya,shu 吋dou 囝nan ' +
  '圩xu 妃pei 糸si 伽qie,ga 佚die 兌rui,yue 吶ne ' +
  '圻yin 夾ga,xia 孛bo 彷fang 忪zhong 杓shao,biao ' +
  '沌zhuan 沒mo 汶men 見xian 車ju,che 呷xia,ga ' +
  '呱gua,gu 妳ni 帑nu 拚pin,fan 拗niu 於wu 枋bing ' +
  '玟min 竺du 肫chun 芾fu 軋zha,ga 長chang ' +
  '陂bei,po 隹cui,wei 亟qi 俟si 剎cha 剋kei 勁jing ' +
  '姣xiao 峒tong 拮jia 枸ju 柢chi 矜guan,qin 祇zhi ' +
  '禺ou 紅gong 紇ge 約yao 耑zhuan,duan 苧zhu 苣qu ' +
  '倆liang,lia 倭wei 剝bao 唔ng,n 員yun 奘zhuang ' +
  '孫xun 挾jia 桁hang 疸da 祕bi 紕bi 耆shi 蚣zhong ' +
  '訑dan 豈kai 鬲li 偺zan 側ze,zhai 區ou ' +
  '參shen,cen,san 啞e 啜chuo 啁zhou,tiao 強jiang ' +
  '從zong 戛ga 捲quan 梡kuan 淨cheng 窕yao 笮zuo ' +
  '紮zha 莞wan 莘xin 蚵ke 責zhai 鳥diao 傖chen ' +
  '喔wo,o 喋zha 單shan,chan 喬jiao 孱can 崴wei ' +
  '幀zhen 惡wu 愒qi 棹zhuo 棣dai,ti 殼qiao 湮yin ' +
  '渦guo 湯shang 湣hun 絡lao 給gei,ji 腌a 覃qin ' +
  '賁ben 貸te 軼die 閒jian 隊zhui 馮ping 傳zhuan ' +
  '勦jiao 嗨hei,hai 嗯ng 奧yu 廈xia 愾xi 搶cheng ' +
  '會kuai 楛ku 煖xuan 琿hui 痳ma 睪ze,gao 睥bi ' +
  '稜ling 筠jun 詻luo 賈gu 鈿dian 雋jun 頓du 飴si ' +
  '馱duo 僮zhuang 僥yao 匱kui 嘐jiao 塹jian 嶄chan ' +
  '摑guo 摻chan 漯ta 瘧yao 碩shi 碣ya 稱chen ' +
  '箄pai,bei 綜zeng 綽chao 綸guan 蓋ge,he,hai ' +
  '裨pi 褚zhu 裯dao 說shuo,shui,yue 鉼ping 銑xi ' +
  '閡he 閤he 麼mo,me 齊zhai 價jie 噓shi 噴fen 墮hui ' +
  '彈tan 徵zheng 憚da 數shuo 樂yue,yao,lao 樅zong ' +
  '槭se 潰hui 熨yu 犛li 緝qi 罷pi 蝦ha 調tiao 誰shei ' +
  '適di,zhe 頡jie 噱jue 噢o 彊qiang 據ji 擇zhai ' +
  '撾zhua 橈nao 歙xi 澤shi 澹tan 澠sheng 瞞men ' +
  '縣xuan 縝zhen 蕃fan 親qing 靦mian 頻bin ' +
  '龜jun,qiu 嚇he 嬤mo 戲hu 擘bai 擭huo 檜hui ' +
  '橾qiao 濯zhao 濬xun 濩hu 禪shan 糝shen 縮su ' +
  '繆miu,miao,liao 縯yin 薔se 蟒meng 蟆mo 螫zhe ' +
  '賺zuan 趨cu 蹊xi 還huan,hai 闆pan 隸dai ' +
  '鮭xie,wa,kui 檳bing 檻jian 瀆dou 燸xu 癘lai ' +
  '瞿ju 薺qi 謬miu 釐li 鎬gao 鎘ge 鎗cheng 鯽ji ' +
  '鵑jian 繫ji 繳zhuo 識zhi 醱po 鏃chuo 鯖qing ' +
  '蘋pin 覺jiao 躂ta 屬zhu 攝nie 鐺cheng 驃piao ' +
  '齜zi 齦yin 贛gong,zhuang 鑰yue 厶mou 彐xue ' +
  '彡xian 癶bo 〇ling'

const HAN = /\p{Script=Han}/u
const WHITESPACE = /\s/
const CACHE_MAX = 4000

let collator: Intl.Collator | null | undefined
let bounds: string[] | undefined
let extra: Map<string, string[]> | undefined
const indexCache = new Map<string, PinyinIndex>()

export interface PinyinIndex {
  /** Lower-cased characters of the text, whitespace removed. */
  chars: string[]
  /** Possible readings for Han characters; null for everything else. */
  readings: Array<string[] | null>
  hasHan: boolean
}

function primaryReading(ch: string): string {
  if (collator === undefined) {
    collator =
      typeof Intl === 'object' && Intl.Collator.supportedLocalesOf(['zh-CN']).length > 0
        ? new Intl.Collator(['zh-Hans-CN', 'zh-CN'])
        : null
  }
  if (!collator) return ''
  bounds ??= [...BOUNDS]
  let lo = 0
  let hi = bounds.length - 1
  let found = -1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (collator.compare(bounds[mid], ch) <= 0) {
      found = mid
      lo = mid + 1
    } else {
      hi = mid - 1
    }
  }
  return found < 0 ? '' : SYLLABLES[found]
}

function readingsOf(ch: string): string[] {
  if (!extra) {
    extra = new Map()
    for (const entry of EXTRA.split(' ')) {
      const [han] = entry
      extra.set(han, entry.slice(han.length).split(','))
    }
  }
  const out = new Set<string>()
  const primary = primaryReading(ch)
  if (primary) out.add(primary)
  for (const r of extra.get(ch) ?? []) out.add(r)
  // ü is typed as v or u
  for (const r of [...out]) if (r.includes('v')) out.add(r.replace(/v/g, 'u'))
  return [...out]
}

/** Cached per text, so typing only re-runs the matcher, never the reading lookup. */
export function getPinyinIndex(text: string): PinyinIndex {
  const cached = indexCache.get(text)
  if (cached) return cached
  const chars: string[] = []
  const readings: Array<string[] | null> = []
  let hasHan = false
  for (const ch of text.toLowerCase()) {
    if (WHITESPACE.test(ch)) continue
    chars.push(ch)
    if (HAN.test(ch)) {
      hasHan = true
      readings.push(readingsOf(ch))
    } else {
      readings.push(null)
    }
  }
  if (indexCache.size >= CACHE_MAX) indexCache.clear()
  const index = { chars, readings, hasHan }
  indexCache.set(text, index)
  return index
}

/**
 * True when the query (whitespace ignored, case-insensitive) spells a run of
 * consecutive characters of the text, each Han character given as itself or as
 * any prefix of any of its readings (full pinyin, initials, or a mix). The run
 * must include at least one Han character, so pure-Latin text never gains hits.
 */
export function pinyinMatch(text: string, query: string): boolean {
  const q = query.toLowerCase().replace(/\s+/g, '')
  if (!q) return false
  const { chars, readings, hasHan } = getPinyinIndex(text)
  if (!hasHan) return false
  const n = chars.length
  const m = q.length
  // 0 = unknown, 1 = no, 2 = yes; keyed by (char index, query offset, used Han)
  const memo = new Uint8Array((n + 1) * (m + 1) * 2)
  const go = (i: number, j: number, usedHan: boolean): boolean => {
    if (j === m) return usedHan
    if (i === n) return false
    const key = ((i * (m + 1) + j) << 1) | (usedHan ? 1 : 0)
    if (memo[key]) return memo[key] === 2
    const rs = readings[i]
    let ok = q.startsWith(chars[i], j) && go(i + 1, j + chars[i].length, usedHan || rs !== null)
    if (!ok && rs) {
      for (const r of rs) {
        let len = 0
        while (len < r.length && j + len < m && r[len] === q[j + len]) len++
        for (; len > 0 && !ok; len--) ok = go(i + 1, j + len, true)
        if (ok) break
      }
    }
    memo[key] = ok ? 2 : 1
    return ok
  }
  for (let start = 0; start < n; start++) if (go(start, 0, false)) return true
  return false
}
