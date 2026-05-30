/* 工作计划应用
 * 数据本地存储于 localStorage，刷新不丢
 */

// ============ 状态 ============
const STORAGE_KEY = "work-planner-data-v1";
const AI_SETTINGS_KEY = "work-planner-ai-settings-v1";
const AI_CACHE_KEY = "work-planner-ai-cache-v1";

// AI 服务商默认配置
const AI_PROVIDERS = {
    kimi: {
        name: "Kimi (Moonshot)",
        baseUrl: "https://api.moonshot.cn/v1",
        defaultModel: "moonshot-v1-8k",
        suggestedModels: ["moonshot-v1-8k", "moonshot-v1-32k", "moonshot-v1-128k", "moonshot-v1-auto", "kimi-latest"],
        format: "openai",
        signupUrl: "https://platform.moonshot.cn",
    },
    deepseek: {
        name: "DeepSeek",
        baseUrl: "https://api.deepseek.com/v1",
        defaultModel: "deepseek-chat",
        suggestedModels: ["deepseek-chat", "deepseek-reasoner"],
        format: "openai",
        signupUrl: "https://platform.deepseek.com",
    },
    anthropic: {
        name: "Anthropic Claude",
        baseUrl: "https://api.anthropic.com/v1",
        defaultModel: "claude-sonnet-4-5",
        suggestedModels: ["claude-sonnet-4-5", "claude-opus-4-1", "claude-haiku-4-5"],
        format: "anthropic",
        signupUrl: "https://console.anthropic.com",
    },
    openai: {
        name: "OpenAI",
        baseUrl: "https://api.openai.com/v1",
        defaultModel: "gpt-4o-mini",
        suggestedModels: ["gpt-4o-mini", "gpt-4o", "gpt-4.1-mini"],
        format: "openai",
        signupUrl: "https://platform.openai.com",
    },
    custom: {
        name: "自定义",
        baseUrl: "",
        defaultModel: "",
        suggestedModels: [],
        format: "openai",
        signupUrl: "",
    },
};

// AI 配置状态
const aiState = {
    enabled: false,
    provider: "kimi",
    baseUrl: AI_PROVIDERS.kimi.baseUrl,
    apiKey: "",
    model: AI_PROVIDERS.kimi.defaultModel,
    fallback: true,
    cacheHours: 24,
};

// 工作时间配置（分钟，相对于当天 0 点）
const SCHEDULE = {
    workStart: 8 * 60,       // 08:00
    workEnd: 17 * 60,        // 17:00
    lunchStart: 12 * 60,     // 12:00
    lunchEnd: 13 * 60,       // 13:00
    bufferMin: 5,            // 任务间缓冲分钟
};

const state = {
    tasks: [],
    projects: [],
    currentView: "today",
    weekOffset: 0, // 周视图偏移量，0 = 本周
    selectedColor: "#5b8def",
    // 批量选择
    selectMode: false,
    selectedIds: new Set(),
};

// ============ 工具函数 ============
const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => document.querySelectorAll(sel);

// 内联 SVG 图标（统一风格）
const ICONS = {
    edit:  '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4z"/></svg>',
    trash: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6M14 11v6"/></svg>',
};

/**
 * 数字 tween 动画：从当前值平滑过渡到目标值
 * 用于进度环、统计数字等
 */
function tweenNumber(el, target, suffix = "", duration = 500) {
    if (!el) return;
    const start = parseInt(el.dataset.tweenValue || "0", 10);
    const t0 = performance.now();
    const ease = (t) => 1 - Math.pow(1 - t, 3); // easeOutCubic

    // 取消之前的动画
    if (el._rafId) cancelAnimationFrame(el._rafId);

    function step(now) {
        const t = Math.min((now - t0) / duration, 1);
        const v = Math.round(start + (target - start) * ease(t));
        el.textContent = v + suffix;
        if (t < 1) {
            el._rafId = requestAnimationFrame(step);
        } else {
            el.dataset.tweenValue = String(target);
            el._rafId = null;
        }
    }
    el._rafId = requestAnimationFrame(step);
}

const uid = () =>
    Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

const todayStr = () => {
    const d = new Date();
    return formatDate(d);
};

const formatDate = (d) => {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return `${y}-${m}-${day}`;
};

const parseDate = (str) => {
    if (!str) return null;
    const [y, m, d] = str.split("-").map(Number);
    return new Date(y, m - 1, d);
};

const weekdayName = (idx) => ["周日", "周一", "周二", "周三", "周四", "周五", "周六"][idx];

const priorityLabel = (p) =>
    ({ high: "高", medium: "中", low: "低" }[p] || "中");

const periodLabel = (p) =>
    ({ morning: "上午", afternoon: "下午", evening: "晚上", unscheduled: "未分配" }[p] || "未分配");

// 分钟数 → "HH:MM"
const minToHM = (m) => {
    const h = Math.floor(m / 60);
    const mm = m % 60;
    return `${String(h).padStart(2, "0")}:${String(mm).padStart(2, "0")}`;
};

// ============ 智能解析：自然语言 → 任务 ============
/**
 * 流水线（先提炼、再拆解）:
 *   原文 → 切分子句 → 抽取意图(动词+宾语+修饰) → 归一(同义合并+从属关系)
 *        → 抽象(精炼标题+优先级+时长) → 拆解(套类型模板生成子任务)
 *
 * 这版重点改进:
 *   - 提炼出"动词+宾语"二元组,而不是逐字保留原句
 *   - 同义动词合并(修/修复/搞定 → 修复)
 *   - 从属关系识别("X,重点是Y" → 主体是 Y, X 作为修饰)
 *   - 抽象后的精炼标题(去掉"一份/一个/紧急"等修饰,统一格式)
 *   - 量词、前缀、语气词都剥离
 */

// 任务类型规则表
const KIND_RULES = [
    { id: "meeting",  keys: ["会议", "评审会", "对齐", "周会", "晨会", "复盘会", "例会", "讨论会", "答辩", "宣讲", "开会", "碰头", "面谈", "约谈", "见面", "见面会", "圆桌", "面试"] },
    { id: "comm",     keys: ["沟通", "对接", "协调", "确认", "讨论", "联系", "答疑", "反馈", "求助", "请示", "请教"] },
    { id: "email",    keys: ["邮件", "邮箱", "回信", "回邮件", "发邮件"] },
    { id: "review",   keys: ["评审", "审核", "审阅", "code review", "review", "走查", "校对", "把关", "复核"] },
    { id: "design",   keys: ["设计", "方案", "架构", "原型", "ui", "建模", "选型", "技术方案", "产品方案"] },
    { id: "report",   keys: ["报告", "汇报", "周报", "月报", "述职", "ppt", "幻灯片", "演示稿", "汇报稿", "演示", "讲稿"] },
    { id: "doc",      keys: ["文档", "说明", "手册", "wiki", "纪要", "归档", "知识库", "需求文档", "设计文档", "笔记", "记录"] },
    { id: "code",     keys: ["开发", "编码", "实现", "重构", "代码", "功能", "接口", "api", "联调", "迁移", "集成", "搭建", "构建"] },
    { id: "fix",      keys: ["修复", "fix", "bug", "缺陷", "故障", "异常", "报错", "调试", "排查", "解决问题", "修问题"] },
    { id: "test",     keys: ["测试", "test", "用例", "回归", "压测", "qa", "验证", "验收"] },
    { id: "deploy",   keys: ["发布", "上线", "部署", "deploy", "release", "投产", "灰度", "热更"] },
    { id: "research", keys: ["调研", "研究", "查阅", "查询", "探索", "spike", "打听", "了解情况", "考察", "竞品分析"] },
    { id: "data",     keys: ["数据", "报表", "表格", "统计", "数据分析", "数据集", "录入", "导出", "对账", "盘点数据"] },
    { id: "learn",    keys: ["学习", "练习", "刷题", "课程", "网课", "看书", "阅读", "看文档", "看资料", "啃", "复习"] },
    { id: "plan",     keys: ["规划", "梳理", "拆解", "盘点", "排期", "目标", "okr", "kpi", "复盘"] },
    { id: "exercise", keys: ["运动", "锻炼", "跑步", "健身", "训练", "瑜伽", "举铁", "撸铁", "拉伸", "散步", "走路"] },
    { id: "summary",  keys: ["总结", "复盘", "回顾", "反思"] },
    { id: "process",  keys: ["处理", "整理", "清理", "归档", "归类"] },  // 兜底"做某事"
];

// 动词同义词归一
const VERB_NORMALIZE = {
    "修": "修复", "修一下": "修复", "修复一下": "修复", "解决": "修复", "搞定": "完成",
    "搞": "做", "弄": "做", "整": "做", "干": "做", "处理掉": "处理",
    "写完": "写", "写一下": "写", "写一个": "写", "写一份": "写", "撰写": "写",
    "做一份": "做", "做一个": "做", "做一下": "做",
    "看一下": "看", "看看": "看", "瞅瞅": "看", "瞅一眼": "看",
    "回一下": "回复", "回个": "回复", "回点": "回复",
    "改一下": "修改", "改改": "修改", "调整一下": "调整", "优化一下": "优化",
    "查一下": "查", "查查": "查", "查询": "查",
    "聊一下": "沟通", "聊聊": "沟通", "聊一聊": "沟通", "对一下": "对接",
    "见一下": "见面", "见个面": "见面", "约一下": "约",
    "复习一下": "复习", "复盘一下": "复盘", "总结一下": "总结",
};

// 标题中要剥离的"无意义量词/修饰前缀",剥离后不影响主体
const FILLER_PREFIX = [
    "今天的", "今日的", "明天的", "今天", "今日", "明天", "这周", "本周", "这个月", "本月",
    "把", "将", "对", "给", "帮", "为", "用", "拿", "拿来", "上",
    "一份", "一个", "一些", "一点", "一下", "一遍", "一次", "一批",
    "几份", "几个", "几本", "几条", "几封", "两三个", "两三份",
    "那个", "这个", "那份", "这份", "那些", "这些",
];

// 量词/数量提示(影响时长估算,但不进标题)
const QUANTITY_HINT = {
    many: ["一批", "大量", "好多", "很多", "不少", "几十", "若干", "成堆"],
    few:  ["几封", "几个", "几份", "两三", "两三个", "两三封", "一两", "一两个"],
    one:  ["一封", "一份", "一个", "一条"],
};

// 优先级触发词
const PRIORITY_HINT = {
    high: ["重点", "重要", "最重要", "必须", "一定", "紧急", "急", "马上", "立刻", "核心", "关键", "首要", "今天必须", "最优先", "head"],
    low:  ["有空", "顺便", "有时间", "如果来得及", "不急", "低优先", "抽空", "选做", "随便", "看心情"],
};

// 拆解模板(每个类型一组子步骤)
const BREAKDOWN_TEMPLATES = {
    report: [
        { name: "列大纲", duration: 20 },
        { name: "收集素材", duration: 30 },
        { name: "撰写正文", duration: 60 },
        { name: "排版自检", duration: 20 },
    ],
    design: [
        { name: "思路梳理", duration: 25 },
        { name: "主体设计", duration: 45 },
        { name: "评审完善", duration: 20 },
    ],
    meeting: [
        { name: "会前准备", duration: 15 },
        { name: "参会", duration: 60 },
        { name: "会后纪要", duration: 15 },
    ],
    review: [
        { name: "材料阅读", duration: 25 },
        { name: "逐项审阅", duration: 30 },
        { name: "整理反馈", duration: 20 },
    ],
    code: [
        { name: "理清思路", duration: 20 },
        { name: "编码实现", duration: 60 },
        { name: "自测验证", duration: 25 },
    ],
    fix: [
        { name: "复现定位", duration: 25 },
        { name: "修复验证", duration: 30 },
    ],
    doc: [
        { name: "列要点", duration: 15 },
        { name: "撰写正文", duration: 40 },
        { name: "校对完善", duration: 15 },
    ],
    research: [
        { name: "资料检索", duration: 20 },
        { name: "阅读消化", duration: 40 },
        { name: "整理结论", duration: 20 },
    ],
    data: [
        { name: "数据准备", duration: 20 },
        { name: "处理分析", duration: 40 },
        { name: "输出结论", duration: 20 },
    ],
    test: [
        { name: "用例梳理", duration: 20 },
        { name: "执行测试", duration: 40 },
        { name: "结果整理", duration: 15 },
    ],
    deploy: [
        { name: "发布准备", duration: 20 },
        { name: "执行发布", duration: 25 },
        { name: "上线观察", duration: 20 },
    ],
    learn: [
        { name: "目标确定", duration: 15 },
        { name: "学习消化", duration: 45 },
        { name: "总结要点", duration: 15 },
    ],
    plan: [
        { name: "盘点现状", duration: 20 },
        { name: "拆解排期", duration: 25 },
    ],
    summary: [
        { name: "回顾梳理", duration: 20 },
        { name: "总结输出", duration: 25 },
    ],
    // 不拆解的:作为单任务
    email:    null,
    comm:     null,
    exercise: null,
    process:  null,
    general:  null,
};

// kind 关键词归一
function detectKindId(text) {
    const t = (text || "").toLowerCase();
    for (const r of KIND_RULES) {
        for (const k of r.keys) {
            if (t.includes(k.toLowerCase())) return r.id;
        }
    }
    return "general";
}

// =================================================================
// 阶段 1: 切分子句
// =================================================================
/**
 * 把整段输入切成"基本子句"列表,每个子句对应一个意图候选
 * 返回: [{ text, periodHint }]
 */
function splitClauses(input) {
    const out = [];

    // 强分隔: 句号、分号、感叹号、换行
    const sentences = input
        .split(/[。．；;！!\n]+/)
        .map((s) => s.trim())
        .filter(Boolean);

    let currentPeriod = null;

    for (let s of sentences) {
        // 句首时段词
        const periodMatch = s.match(/^[\s,，]*(上午|早上|早晨|清晨|今早|下午|傍晚|晚上|夜里|今晚|中午)[\s,，]*/);
        if (periodMatch) {
            const w = periodMatch[1];
            if (/上午|早上|早晨|清晨|今早/.test(w)) currentPeriod = "morning";
            else if (/下午|傍晚/.test(w)) currentPeriod = "afternoon";
            else if (/晚上|夜里|今晚/.test(w)) currentPeriod = "evening";
            else if (/中午/.test(w)) currentPeriod = "noon";
            s = s.slice(periodMatch[0].length).trim();
            if (!s) continue;
        }

        // 句中时段词,把后段切出来
        const innerPeriodRegex = /[,，、]\s*(上午|早上|下午|傍晚|晚上|夜里|今晚|中午)/g;
        let lastIdx = 0;
        const parts = [];
        let m;
        while ((m = innerPeriodRegex.exec(s)) !== null) {
            parts.push({ text: s.slice(lastIdx, m.index), period: currentPeriod });
            const w = m[1];
            if (/上午|早上/.test(w)) currentPeriod = "morning";
            else if (/下午|傍晚/.test(w)) currentPeriod = "afternoon";
            else if (/晚上|夜里|今晚/.test(w)) currentPeriod = "evening";
            else if (/中午/.test(w)) currentPeriod = "noon";
            lastIdx = m.index + m[0].length;
        }
        parts.push({ text: s.slice(lastIdx), period: currentPeriod });

        // 每段再按连接词 + 中文逗号切,但优先识别"X,重点是Y"模式不切
        for (const part of parts) {
            const subClauses = splitWithFocusGuard(part.text);
            for (const sub of subClauses) {
                if (sub.length >= 2) out.push({ text: sub, periodHint: part.period });
            }
        }
    }

    return out;
}

/**
 * 切句子时,保护"X,重点是Y"这种从属结构不被中文逗号切散
 * "X,重点是Y" 整体保留为一个子句,留给 extractIntent 内部处理
 */
function splitWithFocusGuard(text) {
    // 识别 "...重点是 X" / "...主要是 X" 等从属结构
    // 如果整段里有这种结构,保留前半段+从属作为一个子句
    const focusKeywords = ["重点是", "主要是", "核心是", "关键是", "首要是", "主题是", "目标是", "题目是", "内容是", "重点要", "主要要"];
    let processedText = text;
    const placeholders = [];

    // 用占位符保护"X,重点是Y"型结构(逗号不切散)
    for (const kw of focusKeywords) {
        const re = new RegExp(`([^，,。;]*?)[，,]\\s*${kw}\\s*([^，,。;]+)`, "g");
        processedText = processedText.replace(re, (full) => {
            const idx = placeholders.length;
            placeholders.push(full);
            return `__FOCUS_${idx}__`;
        });
    }

    // 现在切分
    const subs = processedText
        .split(/(?:[，,]\s*)?(?:然后|接着|接下来|此外|另外|还要|还得|顺便|再就是|再去|再来|再做|顺手)|[，,]/)
        .map((x) => (x == null ? "" : x.trim()))
        .filter(Boolean);

    // 还原占位符
    return subs.map((s) => {
        return s.replace(/__FOCUS_(\d+)__/g, (_, idx) => placeholders[parseInt(idx, 10)]);
    });
}

// =================================================================
// 阶段 2: 从子句抽取"意图"
// =================================================================
/**
 * 抽取意图: 解析出"动词、宾语、范围、修饰"四元组
 * 返回: { action, object, scope, priority, lockedAt, durationHint, batchHint, periodHint, isFocus, originalText }
 *   或 null (子句没有可识别的任务意图)
 */
function extractIntent(clause) {
    let s = clause.text;
    const periodHint = clause.periodHint;
    const originalText = s;

    // ----- A. 抽时间锚点 -----
    let lockedAt = null;
    const timeRegex = /(\d{1,2})\s*[:：]\s*(\d{2})|(\d{1,2})\s*点(?:钟)?(?:\s*(半|过半|整))?/;
    const tm = s.match(timeRegex);
    if (tm) {
        let h, min = 0;
        if (tm[1] != null) {
            h = parseInt(tm[1], 10);
            min = parseInt(tm[2], 10);
        } else {
            h = parseInt(tm[3], 10);
            if (tm[4] === "半" || tm[4] === "过半") min = 30;
        }
        // 12 小时制猜测
        if (/下午|傍晚|晚上|夜里|今晚/.test(s) && h < 12) h += 12;
        else if (h < 7 && !/上午|早上|早晨|清晨|今早/.test(s)) h += 12;
        lockedAt = h * 60 + min;
        s = s.replace(tm[0], "").trim();
    }

    // ----- B. 抽优先级,并把优先级词从原文中剥离(避免污染 scope/object) -----
    //  注意: "重点"和"主要"留给 E 步骤的 focusMatch 处理,不在这里剥
    const PRIORITY_KEEP_FOR_FOCUS = ["重点", "主要", "核心", "关键", "首要", "重点是", "主要是", "核心是", "关键是", "首要是"];
    let priority = "medium";
    let isFocus = false;
    for (const w of PRIORITY_HINT.high) {
        if (s.includes(w)) {
            priority = "high";
            if (w === "重点" || w === "最重要" || w === "核心" || w === "关键" || w === "首要") {
                isFocus = true;
            }
            // "重点/主要/核心" 留给 E 步骤,不在此剥离
            if (PRIORITY_KEEP_FOR_FOCUS.includes(w)) break;
            // 其它: 把优先级词从原文剥离掉(免得"紧急的登录bug"里"紧急的"残留)
            s = s.replace(new RegExp(w + "(的|地)?", "g"), "").trim();
            break;
        }
    }
    if (priority === "medium") {
        for (const w of PRIORITY_HINT.low) {
            if (s.includes(w)) {
                priority = "low";
                s = s.replace(new RegExp(w + "(的|地)?", "g"), "").trim();
                break;
            }
        }
    }

    // ----- C. 抽时长 -----
    let durationHint = null;
    const durRegex = /(\d+)\s*(分钟|小时|h|min)/i;
    const dm = s.match(durRegex);
    if (dm) {
        const num = parseInt(dm[1], 10);
        const unit = dm[2].toLowerCase();
        durationHint = (unit === "小时" || unit === "h") ? num * 60 : num;
        s = s.replace(dm[0], "").trim();
    } else if (/半小时|半个小时|半个钟头/.test(s)) {
        durationHint = 30; s = s.replace(/半小时|半个小时|半个钟头/, "").trim();
    } else if (/一个小时|一小时|一个钟头|个把小时/.test(s)) {
        durationHint = 60; s = s.replace(/一个小时|一小时|一个钟头|个把小时/, "").trim();
    } else if (/两小时|两个小时/.test(s)) {
        durationHint = 120; s = s.replace(/两小时|两个小时/, "").trim();
    } else if (/三小时|三个小时/.test(s)) {
        durationHint = 180; s = s.replace(/三小时|三个小时/, "").trim();
    }

    // ----- D. 抽数量提示 -----
    let batchHint = null;
    for (const w of QUANTITY_HINT.many) if (s.includes(w)) { batchHint = "many"; break; }
    if (!batchHint) for (const w of QUANTITY_HINT.few) if (s.includes(w)) { batchHint = "few"; break; }
    if (!batchHint) for (const w of QUANTITY_HINT.one) if (s.includes(w)) { batchHint = "one"; break; }

    // ----- E. 处理"X，重点是 Y": Y 是 X 的子焦点,合并到 X 的 scope/desc -----
    let focusHint = null;
    const focusMatch = s.match(/^(.+?)(?:[，,]\s*)?(?:重点是|主要是|核心是|关键是|首要是|主题是|目标是|题目是|内容是|重点要|主要要)[:：]?\s*(.+)$/);
    if (focusMatch) {
        const main = focusMatch[1].trim();
        focusHint = focusMatch[2].trim();
        // 只有 main 本身能解析出有意义任务才保留 main 作主体;否则 Y 作主体
        if (main && main.length >= 2) {
            s = main;
            isFocus = true;
            priority = priority === "low" ? "medium" : (priority === "medium" ? "high" : priority);
        } else {
            s = focusHint;
            focusHint = null;
            isFocus = true;
            priority = priority === "low" ? "medium" : (priority === "medium" ? "high" : priority);
        }
    }

    // ----- F. 剥离句首/句尾修饰 -----
    s = stripFillers(s);
    if (!s || s.length < 1) return null;

    // ----- G. 抽动词+宾语 -----
    const av = extractActionObject(s);
    if (!av) return null;

    // ----- H. 二次清洗:从 scope 里再剥一遍前缀冗余 -----
    if (av.scope) {
        av.scope = stripQuantity(av.scope);
        av.scope = av.scope.replace(/^(再|又|另外|还要|顺便|接着|然后|且)/, "").trim();
        av.scope = av.scope.replace(/(的|之)+$/, "").trim();
    }

    return {
        action: normalizeVerb(av.action),
        object: av.object,
        scope: av.scope,
        priority,
        lockedAt,
        durationHint,
        batchHint,
        periodHint,
        isFocus,
        focusHint,
        originalText,
    };
}

// 剥离句首/句尾的语气词、礼貌词
function stripFillers(s) {
    if (!s) return s;
    let r = s.trim();
    r = r.replace(/^[\s,，、:：·\.\.\.…]+/, "");
    // 句首多重前缀(允许循环剥离)
    let changed = true;
    while (changed) {
        changed = false;
        // "今天要/需要/打算/计划/想/得"
        const m = r.match(/^(?:今天|今日|明天|后天)?(?:要|得|需要|想|打算|准备|计划|去|来|得去|要去|准备去|打算去)/);
        if (m) { r = r.slice(m[0].length).trim(); changed = true; continue; }
        // 副词前缀
        const adv = r.match(/^(再|又|另外|还要|顺便|顺手|接着|然后|且|集中|批量|抽空|有空|还得)/);
        if (adv) { r = r.slice(adv[0].length).trim(); changed = true; continue; }
        // 去 FILLER_PREFIX
        for (const p of FILLER_PREFIX) {
            if (r.startsWith(p)) { r = r.slice(p.length).trim(); changed = true; break; }
        }
    }
    // 句末
    r = r.replace(/[\s,，、。.！!？?]+$/, "");
    r = r.replace(/(吧|呢|啊|哦|呀|嘛|的事情?|这事|这件事|的话)$/, "");
    return r.trim();
}

// 抽取动词 + 宾语 + 范围
// 返回 { action, object, scope } 或 null
function extractActionObject(text) {
    let s = text.trim();
    if (!s) return null;

    // 常用动词字符集合(可作为单字动词的开头)
    const VERBS_1 = "写改修做搞弄整调看读查学练开找约见碰发回算";
    // 双字常见动词
    const VERBS_2_LIST = [
        "修复", "修改", "调整", "优化", "整理", "处理", "清理", "归档",
        "审核", "评审", "审阅", "走查", "校对", "复核",
        "回复", "回信", "发送", "提交", "上线", "发布", "部署",
        "完成", "搞定", "解决",
        "联调", "测试", "验证", "验收",
        "准备", "盘点", "拆解", "规划", "梳理", "总结", "复盘", "回顾",
        "分析", "统计", "计算", "录入", "导出",
        "编码", "实现", "重构", "搭建", "集成", "迁移",
        "调研", "研究", "探索", "了解", "考察", "阅读", "学习", "复习",
        "对接", "沟通", "讨论", "确认",
        "训练", "拉伸", "散步", "健身",
    ];
    // 动词后的补语字(不破坏单字动词识别)
    const COMPLETIVE = "完好掉出毕结";

    // 模式 1: 双字动词在句首
    for (const v of VERBS_2_LIST) {
        if (s.startsWith(v)) {
            const rest = s.slice(v.length).replace(/^[\s,，:：、的]*/, "");
            if (rest.length === 0) {
                return { action: v, object: "", scope: "" };
            }
            return splitObjectScope(rest, v);
        }
    }
    // 模式 1.5: 单字动词在句首(可能跟补语字 完/好/掉,或叠词 看看/瞅瞅)
    const verbCharRe = new RegExp(`^([${VERBS_1}])`);
    const verbCharMatch = s.match(verbCharRe);
    if (verbCharMatch) {
        const v = verbCharMatch[1];
        let rest = s.slice(1);
        // 叠词动词: 看看 → 看, 瞅瞅 → 瞅
        if (rest.startsWith(v)) {
            rest = rest.slice(1);
        } else {
            // 补语字: 写完/做好/搞掉
            const complRe = new RegExp(`^[${COMPLETIVE}]`);
            if (complRe.test(rest)) {
                rest = rest.slice(1);
            }
        }
        rest = rest.replace(/^[\s,，:：、的]*/, "");
        if (rest.length === 0) {
            return { action: v, object: "", scope: "" };
        }
        return splitObjectScope(rest, v);
    }

    // 模式 2: "把 X 动词" 例如 "把方案改改"、"把 PPT 写完"
    if (s.startsWith("把")) {
        let rest = s.slice(1).trim();
        // 末尾匹配双字动词
        let verbAtEnd = null;
        let verbLen = 0;
        for (const v of VERBS_2_LIST) {
            if (rest.endsWith(v)) { verbAtEnd = v; verbLen = v.length; break; }
        }
        // 或末尾的"动词+补语": 改完/写好/搞掉
        if (!verbAtEnd) {
            const m = rest.match(new RegExp(`([${VERBS_1}])([${COMPLETIVE}])$`));
            if (m) { verbAtEnd = m[1]; verbLen = 2; /* 把动词+补语都视作 verbLen 2 */ }
        }
        // 或末尾的叠词单字动词: 改改、看看、整整
        if (!verbAtEnd) {
            const m = rest.match(new RegExp(`([${VERBS_1}])\\1$`));
            if (m) { verbAtEnd = m[1]; verbLen = 2; }
        }
        // 或末尾单字动词
        if (!verbAtEnd) {
            const m = rest.match(new RegExp(`([${VERBS_1}])$`));
            if (m) { verbAtEnd = m[1]; verbLen = 1; }
        }
        if (verbAtEnd) {
            const obj = rest.slice(0, rest.length - verbLen).replace(/[的之了]+$/, "").trim();
            return splitObjectScope(obj, verbAtEnd);
        }
        // 没找到末尾动词,整句作为对象
        return splitObjectScope(rest, "处理");
    }

    // 模式 3: 句尾双字动词
    for (const v of VERBS_2_LIST) {
        if (s.endsWith(v) && s.length > v.length) {
            const obj = s.slice(0, s.length - v.length).replace(/[的之]+$/, "").trim();
            return splitObjectScope(obj, v);
        }
    }

    // 模式 4: 没有明确动词,整句作为对象
    return splitObjectScope(s, "做");
}

// 把对象部分进一步切成 (object 主体 + scope 限定)
// 例如 "Q3 季度汇报 PPT" → object="PPT", scope="Q3 季度汇报"
//      "登录 bug" → object="bug", scope="登录"
//      "客户邮件" → object="邮件", scope="客户"
function splitObjectScope(rawObject, action) {
    rawObject = stripQuantity(rawObject);
    if (!rawObject) return null;

    // 已知主体词列表(出现在末尾就把前面当 scope)
    const KNOWN_OBJECTS = [
        "PPT", "ppt", "幻灯片", "演示稿", "汇报稿", "报告", "周报", "月报", "述职",
        "邮件", "邮箱", "信",
        "bug", "缺陷", "故障", "问题",
        "方案", "架构", "原型", "设计稿",
        "文档", "说明", "手册", "wiki", "纪要", "笔记", "备忘",
        "代码", "接口", "api", "API", "功能", "需求",
        "测试", "用例",
        "会议", "会", "面试", "答辩",
        "数据", "报表", "表格", "统计",
        "课程", "网课", "书",
    ];

    // 优先匹配末尾
    let object = rawObject;
    let scope = "";
    for (const kw of KNOWN_OBJECTS) {
        if (rawObject.toLowerCase().endsWith(kw.toLowerCase()) && rawObject.length > kw.length) {
            object = rawObject.slice(rawObject.length - kw.length);
            scope = rawObject.slice(0, rawObject.length - kw.length).replace(/[的之了]+$/, "").trim();
            break;
        }
        // 也试一下前缀("bug 修复" 这种已经被 verbAtEnd 捕获,这里兜底)
        if (rawObject.toLowerCase().startsWith(kw.toLowerCase())) {
            const tail = rawObject.slice(kw.length).trim();
            if (tail && tail.length <= 3) {
                object = rawObject.slice(0, kw.length);
                scope = tail;
                break;
            }
        }
    }

    return { action, object: object.trim(), scope: scope.trim() };
}

// 剥离量词 "一份/一个/几个/一批" 等
function stripQuantity(s) {
    if (!s) return s;
    let r = s.trim();
    const ALL_Q = [...QUANTITY_HINT.many, ...QUANTITY_HINT.few, ...QUANTITY_HINT.one];
    let changed = true;
    while (changed) {
        changed = false;
        for (const q of ALL_Q) {
            if (r.startsWith(q)) {
                r = r.slice(q.length).replace(/^[的\s]+/, "").trim();
                changed = true;
                break;
            }
        }
        if (changed) continue;
        // 单字量词: 个/份/批/封/条/件/本 (去除残留)
        const m = r.match(/^(个|份|批|封|条|件|本|份儿)/);
        if (m) {
            r = r.slice(m[0].length).replace(/^[的\s]+/, "").trim();
            changed = true;
        }
    }
    return r;
}

function normalizeVerb(v) {
    return VERB_NORMALIZE[v] || v;
}

// =================================================================
// 阶段 3: 归一(同义合并 + 去重)
// =================================================================
function normalizeIntents(intents) {
    if (intents.length === 0) return intents;

    // 第一步: 标准化每个意图的"标识键"(用于去重)
    const tagged = intents.map((it) => ({
        ...it,
        _key: makeIntentKey(it),
    }));

    // 第二步: 按 key 合并(同 key 的合并优先级、合并 batchHint、保留更早的时间锚)
    const merged = new Map();
    for (const it of tagged) {
        if (merged.has(it._key)) {
            const exist = merged.get(it._key);
            // 优先级取较高
            const order = { high: 0, medium: 1, low: 2 };
            if (order[it.priority] < order[exist.priority]) exist.priority = it.priority;
            // 合并 batchHint(都有则取大的)
            if (it.batchHint === "many" || exist.batchHint === "many") exist.batchHint = "many";
            else if (it.batchHint || exist.batchHint) exist.batchHint = exist.batchHint || it.batchHint;
            // 时间锚: 已有锚就保留,新的没锚就忽略
            if (it.lockedAt != null && exist.lockedAt == null) exist.lockedAt = it.lockedAt;
            // 时长: 取较长
            if ((it.durationHint || 0) > (exist.durationHint || 0)) exist.durationHint = it.durationHint;
            // periodHint: 取最早出现的(已合并的不变)
        } else {
            merged.set(it._key, { ...it });
        }
    }

    return [...merged.values()];
}

function makeIntentKey(it) {
    // 用 (object + scope) 作为身份;同物体同范围的合并
    // action 不参与 key,因为 "处理邮件" 和 "回复邮件" 应合并
    return ((it.scope || "") + "::" + (it.object || "")).toLowerCase().replace(/\s+/g, "");
}

// =================================================================
// 阶段 4: 抽象——生成精炼标题、确定 kind、估时
// =================================================================
function abstractIntent(intent) {
    const { action, object, scope, batchHint, durationHint, priority, lockedAt, periodHint, originalText, focusHint } = intent;

    // 标题生成: scope + object 的组合(中文阅读顺序,定语在前)
    // 例: scope="Q3 季度汇报" object="PPT" → "Q3 季度汇报 PPT"
    //     scope="登录" object="bug" → "登录 bug 修复"(动词后置更自然)
    let title = "";
    if (scope && object) {
        // 决定动词放不放进标题:
        // - 名词性短语(报告、PPT、邮件) 通常 "scope + object" 已经清楚要做什么
        // - bug、问题、故障 类一般加上"修复"动词更清楚
        // - 没有 scope 的纯动作("写代码"、"运动")保留动词
        const FIX_LIKE = ["bug", "缺陷", "故障", "问题"];
        const isFixLike = FIX_LIKE.some((w) => object.toLowerCase().includes(w.toLowerCase()));
        if (isFixLike) {
            title = `${scope}${object} 修复`;
        } else {
            title = `${scope} ${object}`.replace(/\s+/g, " ").trim();
        }
    } else if (object) {
        // 没有 scope,根据动词决定是否带动词
        const NEED_VERB = ["做", "完成", "处理", "整理", "搞", "弄"];
        if (NEED_VERB.includes(action)) {
            title = object;
        } else {
            title = `${action}${object}`;
        }
    } else {
        title = action;
    }

    // 标题长度兜底: 太长就截
    title = title.replace(/\s+/g, " ").trim();
    if (title.length > 14) {
        title = smartTruncate(title, 14);
    }

    // 类型识别
    const kindId = detectKindId(`${action}${object}${scope}`);

    // 时长估算
    let duration = durationHint;
    if (!duration) {
        if (kindId === "email") {
            duration = batchHint === "many" ? 40 : batchHint === "few" ? 20 : 30;
        } else if (kindId === "comm") {
            duration = batchHint === "many" ? 30 : 20;
        } else if (kindId === "exercise") {
            duration = 30;
        } else if (kindId === "process") {
            duration = batchHint === "many" ? 45 : 30;
        } else if (BREAKDOWN_TEMPLATES[kindId]) {
            duration = BREAKDOWN_TEMPLATES[kindId].reduce((s, st) => s + st.duration, 0);
        } else {
            duration = 30;
        }
    }

    return {
        title,
        action, object, scope,
        kindId,
        priority,
        duration,
        lockedAt,
        periodHint,
        batchHint,
        focusHint,
        originalText,
    };
}

function smartTruncate(s, max) {
    if (s.length <= max) return s;
    // 在 max 之前找自然断点(空格、标点)
    for (let i = max; i >= max - 4 && i > 0; i--) {
        if (/[\s,，、:：·]/.test(s[i])) return s.slice(0, i).trim();
    }
    return s.slice(0, max);
}

// =================================================================
// 阶段 5: 拆解——按类型套模板
// =================================================================
function expandToTasks(refined) {
    const { title, kindId, priority, duration, lockedAt, action, scope, object, focusHint } = refined;
    const tpl = BREAKDOWN_TEMPLATES[kindId];

    // 不拆解的类型
    if (!tpl) {
        // 通用任务太长就切段
        if ((kindId === "general" || kindId === "process") && duration > 45 && !lockedAt) {
            const chunks = splitDuration(duration, 25, 30);
            if (chunks.length > 1) {
                return chunks.map((d, i) => ({
                    title: `${title}（${i + 1}/${chunks.length}）`,
                    parentTitle: title,
                    stepIndex: i,
                    kind: kindId,
                    priority,
                    duration: d,
                    lockedAt: null,
                }));
            }
        }
        return [{
            title: focusHint ? `${title}（${focusHint}）` : title,
            parentTitle: "",
            stepIndex: null,
            kind: kindId,
            priority,
            duration,
            lockedAt,
        }];
    }

    // 会议: 中段时间锚定
    if (kindId === "meeting") {
        const meetingDur = (duration && duration > 30) ? duration : 60;
        const focusSuffix = focusHint ? `（议题:${focusHint}）` : "";
        return [
            { title: `${title} · 会前准备${focusSuffix}`, parentTitle: title, stepIndex: 0, kind: kindId, priority, duration: 15, lockedAt: null },
            { title: `${title} · 参会`,                    parentTitle: title, stepIndex: 1, kind: kindId, priority, duration: meetingDur, lockedAt },
            { title: `${title} · 会后纪要`,                parentTitle: title, stepIndex: 2, kind: kindId, priority, duration: 15, lockedAt: null },
        ];
    }

    // 其它有模板的: 按模板生成,锚点只对第一步生效,focusHint 注入到"撰写正文"或主步骤
    return tpl.map((step, i) => {
        let stepName = step.name;
        // 把 focusHint 注入到主体步骤(撰写正文/主体设计/编码实现/...)
        if (focusHint) {
            const MAIN_STEPS = ["撰写正文", "主体设计", "编码实现", "处理分析", "执行测试", "学习消化", "拆解排期", "总结输出", "逐项审阅", "阅读消化", "修复验证"];
            if (MAIN_STEPS.includes(step.name)) {
                stepName = `${step.name}（聚焦:${focusHint}）`;
            }
        }
        return {
            title: `${title} · ${stepName}`,
            parentTitle: title,
            stepIndex: i,
            kind: kindId,
            priority,
            duration: step.duration,
            lockedAt: i === 0 ? lockedAt : null,
        };
    });
}

// 切长任务: 每段 [min, max] 之间
function splitDuration(total, minSize, maxSize) {
    const out = [];
    let remain = total;
    while (remain > maxSize) {
        out.push(maxSize);
        remain -= maxSize;
    }
    if (remain > 0) {
        if (remain < minSize && out.length > 0) {
            out[out.length - 1] += remain;
        } else {
            out.push(remain);
        }
    }
    return out.length > 0 ? out : [total];
}

// =================================================================
// 主入口
// =================================================================
/**
 * 解析自然语言文本 → 任务列表
 *
 * @param {string} input
 * @returns {{ tasks: Array, refinedList: Array }}
 */
function planFromText(input) {
    if (!input || !input.trim()) return { tasks: [], refinedList: [] };

    // 1. 切子句
    const clauses = splitClauses(input);

    // 2. 抽取意图
    const intents = [];
    for (const c of clauses) {
        const it = extractIntent(c);
        if (it) intents.push(it);
    }
    if (intents.length === 0) return { tasks: [], refinedList: [] };

    // 3. 归一(同义合并)
    const normalized = normalizeIntents(intents);

    // 4. 抽象(精炼标题、kind、时长)
    const refined = normalized.map(abstractIntent);

    // 5. 拆解
    const tasks = [];
    for (const r of refined) {
        for (const t of expandToTasks(r)) tasks.push(t);
    }

    return { refinedList: refined, tasks };
}


/**
 * 根据当前任务列表，为某一天的任务自动分配时间段。
 *
 * 策略：
 * 1. 已经手动设置过 startMin（人工锁定）的任务作为"固定块"占位，不动它们。
 * 2. 其余任务按 (优先级 → 时长 → 创建时间) 排序：
 *    - 高优先级且 ≥45 分钟的深度任务优先放在 8:00-10:30 黄金时段
 *    - 高/中优先级填满上午剩余时间
 *    - 低优先级和短任务下午
 * 3. 跳过 12:00-13:00 午休。
 * 4. 任务结束后留出 bufferMin 缓冲，再排下一个。
 * 5. 超出 17:00 的任务标记为"未排入"（scheduled = false）。
 *
 * @param {string} dateStr  YYYY-MM-DD
 * @returns {object}        { scheduled: number, overflow: number }
 */
function autoSchedule(dateStr) {
    const dayTasks = state.tasks.filter(
        (t) => t.date === dateStr && !t.done
    );

    // 三类：
    // 1. 锁定任务（用户手动锁定时间，已有 startMin）→ 不动
    // 2. 时间锚点任务（lockedAt != null，比如 10 点开会）→ 必须在指定时间开始
    // 3. 普通待排任务 → 自由排
    const locked = dayTasks.filter((t) => t.locked && t.startMin != null);
    const anchored = dayTasks.filter((t) => !(t.locked && t.startMin != null) && t.lockedAt != null);
    const pending = dayTasks.filter(
        (t) => !(t.locked && t.startMin != null) && t.lockedAt == null
    );

    // 重置非锁定任务的时间窗
    [...anchored, ...pending].forEach((t) => {
        t.startMin = null;
        t.endMin = null;
        t.scheduled = false;
    });

    // 占位区间集合（含午休 + 锁定任务）
    const occupied = [
        [SCHEDULE.lunchStart, SCHEDULE.lunchEnd],
        ...locked.map((t) => [t.startMin, t.endMin]),
    ];

    // 先把锚点任务（会议）放到 lockedAt 处
    // 按 lockedAt 排序，遇到冲突时往后推
    anchored.sort((a, b) => a.lockedAt - b.lockedAt);
    for (const t of anchored) {
        const dur = t.duration || 30;
        let start = t.lockedAt;
        // 检查与已占用区间冲突，冲突就报警但仍然放进去（用户的明确时间约束优先）
        const end = Math.min(start + dur, SCHEDULE.workEnd);
        t.startMin = start;
        t.endMin = end;
        t.scheduled = true;
        occupied.push([start, Math.min(end + SCHEDULE.bufferMin, SCHEDULE.workEnd)]);
    }
    occupied.sort((a, b) => a[0] - b[0]);

    // 排序待排任务：
    //   - 同根子任务必须保持 stepIndex 顺序（依赖关系）
    //   - 不同任务之间按 优先级 → 时长 → 创建时间
    // 实现方式：先把同根的 group 起来，每个 group 视为一个"链"
    const prioOrder = { high: 0, medium: 1, low: 2 };

    // 按 parentTitle 分组
    const groups = new Map();
    for (const t of pending) {
        const key = t.parentTitle || `__solo_${t.id}`;
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(t);
    }
    // 组内按 stepIndex 排序
    for (const arr of groups.values()) {
        arr.sort((a, b) => (a.stepIndex ?? 0) - (b.stepIndex ?? 0));
    }
    // 组的优先级 = 组内最高优先级；时长 = 组内总时长
    const groupArr = [...groups.values()].map((arr) => {
        let topPrio = 2;
        let totalDur = 0;
        for (const t of arr) {
            topPrio = Math.min(topPrio, prioOrder[t.priority] ?? 1);
            totalDur += t.duration || 30;
        }
        return { tasks: arr, topPrio, totalDur };
    });
    groupArr.sort((a, b) => {
        if (a.topPrio !== b.topPrio) return a.topPrio - b.topPrio;
        if (a.totalDur !== b.totalDur) return b.totalDur - a.totalDur;
        return (a.tasks[0].createdAt || "").localeCompare(b.tasks[0].createdAt || "");
    });

    // 在 occupied 之外，找出可用的空闲区间（[start, end] 列表）
    function getFreeSlots() {
        const slots = [];
        let cursor = SCHEDULE.workStart;
        const sorted = [...occupied].sort((a, b) => a[0] - b[0]);
        for (const [s, e] of sorted) {
            if (s > cursor) slots.push([cursor, s]);
            cursor = Math.max(cursor, e);
        }
        if (cursor < SCHEDULE.workEnd) slots.push([cursor, SCHEDULE.workEnd]);
        return slots;
    }

    function occupy(s, e) {
        occupied.push([s, e]);
    }

    let scheduled = 0;
    let overflow = 0;

    // 按组逐个排（组内任务之间不强制连续，但顺序保证）
    for (const group of groupArr) {
        // 组内有 N 个子任务，逐一排，每个都要在前一个的 endMin 之后开始
        let earliestStart = SCHEDULE.workStart;
        for (const t of group.tasks) {
            const dur = t.duration || 30;
            const slots = getFreeSlots().filter((s) => s[1] >= earliestStart);

            const isDeep = t.priority === "high" && dur >= 45;
            const isLight = t.priority === "low";

            // 候选 slot：长度足够 + 起点不早于 earliestStart
            const candidates = slots
                .map((s) => [Math.max(s[0], earliestStart), s[1]])
                .filter((s) => s[1] - s[0] >= dur);

            if (candidates.length === 0) {
                t.scheduled = false;
                overflow++;
                // 这个排不下后续子任务也排不下，但仍尝试（可能整体溢出）
                continue;
            }

            candidates.sort((a, b) => slotScore(a, isDeep, isLight) - slotScore(b, isDeep, isLight));
            const [slotStart] = candidates[0];
            t.startMin = slotStart;
            t.endMin = slotStart + dur;
            t.scheduled = true;
            scheduled++;
            earliestStart = t.endMin; // 下一个子任务必须在它之后

            const occupyEnd = Math.min(t.endMin + SCHEDULE.bufferMin, SCHEDULE.workEnd);
            occupy(slotStart, occupyEnd);
        }
    }

    save();
    return { scheduled, overflow };
}

// 给一个空闲段打分（越低越优先选用）
function slotScore(slot, isDeep, isLight) {
    const [start] = slot;
    const morningEnd = SCHEDULE.lunchStart;
    const afternoonStart = SCHEDULE.lunchEnd;

    if (isDeep) {
        // 深度任务：越早越好（最佳 8:00-10:30）
        if (start < morningEnd) return start; // 上午直接用 start 排序
        return start + 10000; // 下午罚分
    }
    if (isLight) {
        // 轻任务：越靠下午越好
        if (start >= afternoonStart) return start; // 下午正常
        // 上午罚分但还是会用（避免下午满）
        return start + 5000;
    }
    // 中等任务：均匀分布，先紧凑填上午
    return start;
}

/**
 * 清除某天所有任务的排程（保留锁定的）
 */
function clearSchedule(dateStr) {
    state.tasks
        .filter((t) => t.date === dateStr && !t.locked)
        .forEach((t) => {
            t.startMin = null;
            t.endMin = null;
            t.scheduled = false;
        });
    save();
}

// ============ 任务建议库 ============
/**
 * 建议结构：
 *   通用 default + 各 kind 专用 + 部分 kind 的子步骤专用
 * 按 (kindId, stepName) 查找；找不到就回退到 (kindId) 整体；再回退到 default
 *
 * 每条建议带 id，用于在 task.suggestionsRead 里记录已勾选状态
 */
const SUGGESTIONS = {
    // ===== 通用（所有任务都附加） =====
    default: {
        ideas: [
            { id: "g_i1", text: "动手前先用一句话说清「做完是什么样」——这就是你的小目标。" },
            { id: "g_i2", text: "卡住超过 15 分钟说明方法不对，停下来重新想思路而不是硬磕。" },
        ],
        efficiency: [
            { id: "g_e1", text: "前 5 分钟启动困难是正常现象，先做最简单那步把惯性带起来。" },
            { id: "g_e2", text: "关掉聊天软件、邮件提醒、手机置于视线外，专注一段是一段。" },
            { id: "g_e3", text: "按 25/5 番茄节奏:专注 25 分钟，站起来活动 5 分钟，效率比硬干高。" },
        ],
        pitfalls: [
            { id: "g_p1", text: "不要追求「完美的开始」，先有粗糙版本再迭代。" },
            { id: "g_p2", text: "做完别立刻交，留 5 分钟自查一遍——80% 的低级错误能在这一步发现。" },
        ],
        done: [
            { id: "g_d1", text: "和动手前定的「做完是什么样」对照一遍，没差就算完成。" },
        ],
    },

    // ===== 报告/PPT =====
    report: {
        ideas: [
            { id: "rep_i1", text: "金字塔原理:结论先行、纵向支撑、横向并列，受众一眼看到重点。" },
            { id: "rep_i2", text: "每页只讲一件事，标题就是这页的结论本身（如「销量增长 30%」，而不是「销量情况」）。" },
            { id: "rep_i3", text: "图表 > 表格 > 文字。能用图就别堆字，能用数字就别用形容词。" },
        ],
        efficiency: [
            { id: "rep_e1", text: "先用纯文本/纸笔列大纲，骨架定了再开 PPT，避免边做边想浪费时间。" },
            { id: "rep_e2", text: "复用以前的母版/配色，别每份都重设样式。" },
        ],
        pitfalls: [
            { id: "rep_p1", text: "不要在大纲没定就开始排版美化——70% 的返工源自这一步。" },
            { id: "rep_p2", text: "动画和炫技图表大概率是减分项，干净清晰比花哨重要。" },
        ],
        done: [
            { id: "rep_d1", text: "通读一遍能在 1 分钟内讲清楚核心论点。" },
            { id: "rep_d2", text: "字号、配色、对齐三处统一；没有错别字。" },
        ],
        // 子步骤专用（按 stepName 匹配）
        steps: {
            "列大纲": {
                ideas: [
                    { id: "rep_s1_1", text: "先回答三个问题:为什么做这件事？现状/方案是什么？接下来怎么办？" },
                    { id: "rep_s1_2", text: "大纲控制在 5-7 个一级标题，再多就该拆篇。" },
                ],
            },
            "撰写正文": {
                ideas: [
                    { id: "rep_s3_1", text: "按大纲一页一页填，先填完所有页再回头优化措辞，不要逐页打磨。" },
                ],
            },
            "排版自检": {
                ideas: [
                    { id: "rep_s4_1", text: "口播一遍——拗口的句子、过长的段落都会暴露出来。" },
                ],
            },
        },
    },

    // ===== 设计/方案 =====
    design: {
        ideas: [
            { id: "des_i1", text: "先想「不做」或「用最笨办法做」会怎样——这是判断方案价值的基线。" },
            { id: "des_i2", text: "至少准备 2 个方案，对比着说才能让决策者真的做决策。" },
        ],
        efficiency: [
            { id: "des_e1", text: "用纸笔/白板画草图比直接开 Figma 快 10 倍。" },
        ],
        pitfalls: [
            { id: "des_p1", text: "不要陷入「为了完整覆盖所有边界」，先把主路径设计清楚，边界单独章节列。" },
        ],
        done: [
            { id: "des_d1", text: "能向一个不熟悉的人 5 分钟讲完，对方能复述出关键决策点。" },
        ],
    },

    // ===== 评审/审核 =====
    review: {
        ideas: [
            { id: "rev_i1", text: "评审先看「决策点」——大方向对了再抠细节，反过来就是浪费时间。" },
            { id: "rev_i2", text: "建设性的反馈 = 现象 + 影响 + 建议，三段式比单纯指出问题有用。" },
        ],
        efficiency: [
            { id: "rev_e1", text: "通读一遍只挑红线问题，第二遍再细抠——别第一遍就钻进细节。" },
        ],
        pitfalls: [
            { id: "rev_p1", text: "不要把个人偏好包装成「问题」——「我会这么做」和「这有错」是两件事。" },
        ],
        done: [
            { id: "rev_d1", text: "反馈分级（必须改 / 建议改 / 可讨论），让作者知道轻重。" },
        ],
    },

    // ===== 会议 =====
    meeting: {
        ideas: [
            { id: "mtg_i1", text: "进会前先想清楚「我要从这个会带走什么」——没目标的会议大概率浪费时间。" },
            { id: "mtg_i2", text: "话少、说重点，别用会议替代思考。" },
        ],
        efficiency: [
            { id: "mtg_e1", text: "主持人提前 5 分钟测投屏/会议链接/Demo 环境，开会才不慌。" },
            { id: "mtg_e2", text: "全程开摄像头会显著提高参与感和效率。" },
        ],
        pitfalls: [
            { id: "mtg_p1", text: "讨论跑偏立刻拉回:「这个我们会后单聊，先回到主题」。" },
            { id: "mtg_p2", text: "没有明确结论的会议等于没开——结束前一定 sync 决议、负责人、deadline。" },
        ],
        done: [
            { id: "mtg_d1", text: "会议纪要含:决议、待办（含负责人和时间）、争议点、下次同步时间。" },
        ],
        steps: {
            "会前准备": {
                ideas: [
                    { id: "mtg_s1_1", text: "提前看议程/材料，准备 1-2 句话开场（如「今天主要想对齐...，希望产出...」）。" },
                ],
            },
            "参会": {
                ideas: [
                    { id: "mtg_s2_1", text: "记录用关键词不用整句——边听边写整句必丢信息。" },
                ],
            },
            "会后纪要": {
                ideas: [
                    { id: "mtg_s3_1", text: "立刻写！1 小时之后细节就模糊了。重点是决议和待办，不是对话流水账。" },
                ],
            },
        },
    },

    // ===== 邮件 =====
    email: {
        ideas: [
            { id: "em_i1", text: "邮件 4D 法:删（无关的）、做（≤2 分钟立刻回）、委派（不该自己处理）、延后（标记后专门处理）。" },
            { id: "em_i2", text: "回复时把结论写第一句，背景细节往后放——对方未必有耐心读完。" },
        ],
        efficiency: [
            { id: "em_e1", text: "集中 25-40 分钟批处理，别穿插在其他任务里——切换成本太高。" },
            { id: "em_e2", text: "重要的不要用邮件——同步沟通效率高 10 倍。" },
        ],
        pitfalls: [
            { id: "em_p1", text: "情绪化邮件先存草稿，过 10 分钟再读一遍再发。" },
        ],
        done: [
            { id: "em_d1", text: "收件箱清零或所有需回的都已回复/标记延后。" },
        ],
    },

    // ===== 沟通对接 =====
    comm: {
        ideas: [
            { id: "cm_i1", text: "找人前先列要问的问题清单，一次问完，少打扰对方。" },
            { id: "cm_i2", text: "异步沟通一次给完背景+问题+你的初步想法，对方决策成本低，回得也快。" },
        ],
        efficiency: [
            { id: "cm_e1", text: "能 5 分钟语音说清楚的，别打字 30 分钟。" },
        ],
        pitfalls: [
            { id: "cm_p1", text: "不要只问「行不行」，要问「这样做你看怎么样，还是 A/B 方案更合适」——给对方决策抓手。" },
        ],
        done: [
            { id: "cm_d1", text: "对话有明确结论:谁、什么时候、做什么。" },
        ],
    },

    // ===== 开发/编码 =====
    code: {
        ideas: [
            { id: "cd_i1", text: "先写最简实现跑通主路径，再优化 + 加边界。直接奔完美方案大概率烂尾。" },
            { id: "cd_i2", text: "动手前在脑子里走一遍数据流:输入 → 处理 → 输出，能不能讲清楚。讲不清就别写。" },
        ],
        efficiency: [
            { id: "cd_e1", text: "小步提交:每完成一个能跑的小单元就 commit，方便回滚也方便回顾。" },
            { id: "cd_e2", text: "复用现有工具/库别重造轮子，但要看清依赖项的成本。" },
        ],
        pitfalls: [
            { id: "cd_p1", text: "过度设计——「以后可能要扩展」这种场景大部分不会发生。先满足当前需求。" },
            { id: "cd_p2", text: "提交前自己 review 一遍——别让别人给你挑显而易见的低级错误。" },
        ],
        done: [
            { id: "cd_d1", text: "本地测试通过、关键边界覆盖、有必要的注释，且自己 review 过。" },
        ],
    },

    // ===== Bug/修复 =====
    fix: {
        ideas: [
            { id: "fx_i1", text: "稳定复现是定位的前提——能 100% 复现，问题已经解决一半。" },
            { id: "fx_i2", text: "二分法定位比逐行 debug 快得多——分段注释/日志缩小范围。" },
            { id: "fx_i3", text: "先看最近一次提交/上线变更，80% 的新问题来自最近的改动。" },
        ],
        efficiency: [
            { id: "fx_e1", text: "记录复现步骤、环境、版本，避免来回猜测。" },
        ],
        pitfalls: [
            { id: "fx_p1", text: "不要「修了再说」——理解问题根因，不然过两天又复发。" },
            { id: "fx_p2", text: "改完一定回归测:你的修复可能引入新的 bug。" },
        ],
        done: [
            { id: "fx_d1", text: "原现象不再复现，相关边界场景也验证过。" },
        ],
    },

    // ===== 测试 =====
    test: {
        ideas: [
            { id: "ts_i1", text: "覆盖优先级:主路径 → 异常/边界 → 性能/安全。别一开始就抠极端 case。" },
        ],
        efficiency: [
            { id: "ts_e1", text: "用例尽量自动化，手工 case 留给真的不好自动化的部分。" },
        ],
        pitfalls: [
            { id: "ts_p1", text: "通过 ≠ 没问题——想想还有什么场景没覆盖。" },
        ],
        done: [
            { id: "ts_d1", text: "用例全跑过且阅过结果，记录失败用例和修复跟踪。" },
        ],
    },

    // ===== 发布/部署 =====
    deploy: {
        ideas: [
            { id: "dp_i1", text: "上线前过一遍 checklist:备份、回滚预案、监控、值班同步。" },
        ],
        efficiency: [
            { id: "dp_e1", text: "灰度先行——10% 流量观察 30 分钟没问题再放量。" },
        ],
        pitfalls: [
            { id: "dp_p1", text: "周五下午别上线，半夜也别上线（除非真的必要）。" },
            { id: "dp_p2", text: "上线后留人观察至少 30 分钟，别发完就散。" },
        ],
        done: [
            { id: "dp_d1", text: "核心指标和错误率正常，无用户反馈异常。" },
        ],
    },

    // ===== 文档 =====
    doc: {
        ideas: [
            { id: "dc_i1", text: "想清楚「读者是谁、读完要做什么」——文档是给读者用的，不是给作者写的。" },
            { id: "dc_i2", text: "技术文档结构:是什么（结论）→ 为什么（背景）→ 怎么用（操作）→ 注意（风险）。" },
        ],
        efficiency: [
            { id: "dc_e1", text: "先列要点（一级标题），再填正文，最后加示例和图——分层写比线性写快得多。" },
        ],
        pitfalls: [
            { id: "dc_p1", text: "别把文档写成自言自语——多用主动语态、第二人称。" },
        ],
        done: [
            { id: "dc_d1", text: "找一个不熟悉的人读一遍，能看懂且没疑问。" },
        ],
    },

    // ===== 调研/研究 =====
    research: {
        ideas: [
            { id: "rs_i1", text: "调研先定问题:你想回答什么具体问题？没问题的调研容易变成漫无目的的浏览。" },
            { id: "rs_i2", text: "5 句话总结法——读完任何资料，逼自己用 5 句话讲清核心，不能就再读一遍。" },
        ],
        efficiency: [
            { id: "rs_e1", text: "先看摘要+结论决定要不要细读，70% 的资料只值得扫一眼。" },
        ],
        pitfalls: [
            { id: "rs_p1", text: "信息收集过度——超过 5-6 个来源边际收益就很低了，该停了。" },
        ],
        done: [
            { id: "rs_d1", text: "形成 1 页结论，含:原始问题、关键发现、建议下一步。" },
        ],
    },

    // ===== 数据/报表 =====
    data: {
        ideas: [
            { id: "dt_i1", text: "拿到数据先看分布和异常值——脏数据进，垃圾结果出。" },
            { id: "dt_i2", text: "分析前先想「假设」——你以为会看到什么？这样有结果时才能判断意外。" },
        ],
        efficiency: [
            { id: "dt_e1", text: "复用现成模板/脚本，别每次都从空 Excel 开始。" },
        ],
        pitfalls: [
            { id: "dt_p1", text: "相关 ≠ 因果——别看到两个数字一起涨就下结论。" },
        ],
        done: [
            { id: "dt_d1", text: "结论有数据支撑，且能回答开始时定的具体问题。" },
        ],
    },

    // ===== 学习 =====
    learn: {
        ideas: [
            { id: "ln_i1", text: "费曼学习法:能用自己的话给一个不懂的人讲明白，才算真的学会。" },
            { id: "ln_i2", text: "学完立刻找一个练习/项目去用——不用就忘。" },
        ],
        efficiency: [
            { id: "ln_e1", text: "番茄钟比「学一下午」高效——长时间硬学后半程基本是假学习。" },
        ],
        pitfalls: [
            { id: "ln_p1", text: "看视频/读书的「被动学习」参与感强但效果差——主动做笔记、做题。" },
        ],
        done: [
            { id: "ln_d1", text: "能复述要点，且做对了练习/能解决实际问题。" },
        ],
    },

    // ===== 规划 =====
    plan: {
        ideas: [
            { id: "pl_i1", text: "目标 → 任务 → 子任务 → 时间，自顶向下拆，每层只关心当前层级。" },
            { id: "pl_i2", text: "计划留 30% 缓冲——95% 的人都低估时间。" },
        ],
        efficiency: [
            { id: "pl_e1", text: "用 MoSCoW 法分优先级:必须做（M）、应该做（S）、可以做（C）、不做（W）。" },
        ],
        pitfalls: [
            { id: "pl_p1", text: "计划做太细容易变成幻想——大方向定好就行，细节边走边调。" },
        ],
        done: [
            { id: "pl_d1", text: "知道下一步具体是什么、什么时候做、要花多久。" },
        ],
    },

    // ===== 运动 =====
    exercise: {
        ideas: [
            { id: "ex_i1", text: "动起来比强度重要——10 分钟也比 0 分钟好。" },
        ],
        efficiency: [
            { id: "ex_e1", text: "晨练能提神一整天，午后 3-5 点是力量训练的黄金期。" },
        ],
        pitfalls: [
            { id: "ex_p1", text: "刚开始别冲量——伤了反而几周练不了。循序渐进。" },
        ],
        done: [
            { id: "ex_d1", text: "心率到位、稍微出汗、感觉松快了。" },
        ],
    },
};

// ============ 扩展建议库(专业深度版) ============
/**
 * 每条建议可以带 ctx 标签:
 *   - "high"      : 仅高优先级任务显示
 *   - "low"       : 仅低优先级任务显示
 *   - "long"      : 仅长任务(>=45min)显示
 *   - "short"     : 仅短任务(<30min)显示
 *   - "morning"   : 仅上午时段显示
 *   - "afternoon" : 仅下午时段显示
 *   - "running"   : 仅"进行中"任务显示
 *   - "step:X"    : 仅当任务是父任务的"X"子步骤时显示
 *
 * 没有 ctx 的建议:对所有该 kind 任务通用
 *
 * getSuggestionsFor 会根据 task 当前状态过滤,确保展示出来的都贴合当前情境
 */
const SUGGESTIONS_EXT = {
    // ===== 通用强化 =====
    default: {
        ideas: [
            { id: "gx_i1", text: "把任务定义到「具体可验证」:不是「学一下 X」,而是「能自己讲出 3 个核心概念」。" },
            { id: "gx_i2", text: "时间反推法:从 deadline 倒推每一步该什么时候完成,留 30% 缓冲。", ctx: "long" },
        ],
        efficiency: [
            { id: "gx_e1", text: "进入工作前,清空桌面、关掉邮箱通知、设手机静音 5 秒钟省后面 30 分钟。" },
            { id: "gx_e2", text: "时间太短先做最关键 20% 的部分(80/20 法则),别想着面面俱到。", ctx: "short" },
            { id: "gx_e3", text: "现在是上午黄金时段,把这件事放心做深做透,杂事下午再处理。", ctx: "morning" },
            { id: "gx_e4", text: "下午精力较弱,适合做需要交流、整理性质的工作,深度任务往后让。", ctx: "afternoon" },
        ],
        pitfalls: [
            { id: "gx_p1", text: "「先研究工具再开始」往往是拖延的伪装——先用最熟的工具干起来。" },
            { id: "gx_p2", text: "任务卡 30 分钟以上还在原地,大概率是任务定义不清,不是能力不够。", ctx: "running" },
        ],
        done: [
            { id: "gx_d1", text: "做完后写一句话总结「这次的关键产出是什么」——以后回看快速 recall。" },
        ],
    },

    // ===== 报告/PPT 专业扩展 =====
    report: {
        ideas: [
            { id: "rx_i1", text: "「what-so what-now what」三段式:发生了什么、意味着什么、接下来怎么办。" },
            { id: "rx_i2", text: "听众导向:对老板讲结论和资源、对同行讲思路和数据、对下属讲行动和分工。" },
            { id: "rx_i3", text: "数字会说话:把「显著提升」换成「提升 23%」,可信度立刻不一样。" },
            { id: "rx_i4", text: "时间长(超 1 小时)别一气呵成,分两次做:第一次填内容、第二次打磨。", ctx: "long" },
            { id: "rx_i5", text: "对外正式汇报,准备一页「电梯讲解版」——3 句话讲完,以防开场被追问。", ctx: "high" },
        ],
        efficiency: [
            { id: "rx_e1", text: "PPT 模板别重新选,用公司/项目固定那套——省时间也保持一致性。" },
            { id: "rx_e2", text: "复杂图表先在 Excel/纸上画通,再放进 PPT,避免反复改。" },
            { id: "rx_e3", text: "短任务别开 PPT,直接用文档纲要列出来——形式不重要,信息密度重要。", ctx: "short" },
        ],
        pitfalls: [
            { id: "rx_p1", text: "标题写成「XXX 情况」「关于 XXX」,听众看完不知道你结论是什么。" },
            { id: "rx_p2", text: "每页字超过 6 行,读者就放弃读,改听你讲——但你讲不过你的字。" },
            { id: "rx_p3", text: "用「我们认为」「应该」「可能」太多,显得没有底气;能确定的就直接说。" },
            { id: "rx_p4", text: "动画切换、3D 图表、夸张配色——99% 都是减分项。" },
        ],
        done: [
            { id: "rx_d1", text: "脱稿过一遍,卡壳的地方就是你没想清楚的——回去补充。" },
            { id: "rx_d2", text: "找一个没参与的人看一遍,问 ta「你印象最深的是什么」,验证你的核心信息有没有传到。" },
        ],
    },

    // ===== Bug 修复专业扩展 =====
    fix: {
        ideas: [
            { id: "fx_xi1", text: "Bug 报告三段式:① 最小复现路径(精确到字符级输入) ② 期望 vs 实际 ③ 环境(系统、版本、依赖锁文件 hash)。" },
            { id: "fx_xi2", text: "用 git bisect 二分历史:`git bisect start; git bisect bad HEAD; git bisect good <last-known-good>`,每次跑能复现 bug 的最小测试。" },
            { id: "fx_xi3", text: "症状不等于根因——比如「页面白屏」可能源自后端 500、前端 JS 异常、CSS 失效,先定位到是哪一层。" },
            { id: "fx_xi4", text: "线上紧急故障:先回滚或开关降级,再慢慢查根因——别在用户头上调试。", ctx: "high" },
            { id: "fx_xi5", text: "改完原 bug 别只测正向场景,跑一下: ① bug 的反向用例 ② 同函数全部单测 ③ 调用方上层 3 个场景。" },
        ],
        efficiency: [
            { id: "fx_xe1", text: "复现成本高的 bug,先在本地写最小 repro 把它「包装成」快速复现的脚本/单测,后续每次试错只需几秒。" },
            { id: "fx_xe2", text: "看 stack trace 时,跳过框架层,先看你自己代码出现的最深一层——80% bug 在那一行附近。" },
            { id: "fx_xe3", text: "高优 bug 时间紧,先用最直接的修法上线,完整重构改进单独排期。", ctx: "high" },
        ],
        pitfalls: [
            { id: "fx_xp1", text: "「先试试看」改一行就 push,大概率引入新 bug——理解了根因再改。" },
            { id: "fx_xp2", text: "看到一个错就改一个,可能是治标不治本——问 5 次「为什么会这样」找到第一推动力。" },
            { id: "fx_xp3", text: "别在 bug 不能稳定复现前就提交修复——你不知道修没修对。" },
            { id: "fx_xp4", text: "改完不写测试,过两周一定会复发。一个 bug 的修复 = 一个测试用例。" },
        ],
        done: [
            { id: "fx_xd1", text: "原 bug 不再复现 + 关联的 3 个边界场景验证 + 留一个回归测试用例。" },
            { id: "fx_xd2", text: "写一段「故障复盘」记录:症状、根因、修复、预防——下次类似问题直接 grep 历史。" },
        ],
    },

    // ===== 开发/代码专业扩展 =====
    code: {
        ideas: [
            { id: "cx_i1", text: "写代码前先在脑子里走数据流:输入是什么 → 经过哪些处理 → 输出什么。讲不清就别开始。" },
            { id: "cx_i2", text: "先写出最 dirty 但能跑的版本(MVP),再迭代优化——别一开始就追求完美架构。" },
            { id: "cx_i3", text: "命名是设计的一半:函数名讲清楚「做什么」,不需要看实现就能用。" },
            { id: "cx_i4", text: "复杂逻辑写一段注释解释「为什么这样写」(why),不是「这是什么」(what)——what 看代码就知道。" },
            { id: "cx_i5", text: "新功能写完先自测 happy path,再补 1-2 个最容易踩的边界(空、null、超长、并发)。" },
        ],
        efficiency: [
            { id: "cx_e1", text: "小步提交:每完成一个能跑的小单元就 commit,方便回滚和回顾。每次提交说明一句话讲清做了什么。" },
            { id: "cx_e2", text: "复用现有工具/库别重造轮子,但要看清依赖项的成熟度和社区活跃度。" },
            { id: "cx_e3", text: "IDE 快捷键、模板、snippets 是开发效率的隐形 5 倍——花一天学一次,后面省一辈子。" },
        ],
        pitfalls: [
            { id: "cx_p1", text: "过度设计:「以后可能要扩展」90% 不会发生,YAGNI——You Aren't Gonna Need It。" },
            { id: "cx_p2", text: "提交前不自己 review 一遍——别让别人挑显而易见的低级错误。" },
            { id: "cx_p3", text: "复制黏贴超过 3 行就该考虑抽函数,但抽得太早也是坑——3 处用了再抽。" },
            { id: "cx_p4", text: "依赖第三方 API 不做 fallback——线上一定会被打脸。", ctx: "high" },
        ],
        done: [
            { id: "cx_d1", text: "本地测试通过、关键边界覆盖、注释充分、已 self-review、commit message 清楚。" },
        ],
    },

    // ===== 会议专业扩展 =====
    meeting: {
        ideas: [
            { id: "mx_i1", text: "进会前 3 个问题:① 这会的目标是什么(对齐?决策?分享?) ② 我要带走什么 ③ 没我会怎么样。" },
            { id: "mx_i2", text: "决策类会议:开会前每方先发自己的方案/数据,会上只谈分歧——别把会议当成「看材料的时间」。" },
            { id: "mx_i3", text: "高优先级的关键会议,提前 30 分钟排练你要讲的内容、预想可能的提问。", ctx: "high" },
            { id: "mx_i4", text: "对外重要会议(客户/合作方),提前 10 分钟到会议室——技术问题永远比预期多。", ctx: "high" },
        ],
        efficiency: [
            { id: "mx_e1", text: "提前 5 分钟测投屏/会议链接/Demo——线上会议有 80% 的卡顿来自这一步。" },
            { id: "mx_e2", text: "讨论跑偏立刻拉回:「这个我们会后单聊,先回到主题」,主持人天职。" },
            { id: "mx_e3", text: "短会(30 分钟内)别加冰桑暖场,直接进议题——时间太短禁不起寒暄。", ctx: "short" },
        ],
        pitfalls: [
            { id: "mx_p1", text: "没有会前材料的会议大概率是漫谈——主动 push 一句「会前看下材料,会上直接讨论」。" },
            { id: "mx_p2", text: "会议结束没明确「谁、什么时候、做什么」,等于没开。" },
            { id: "mx_p3", text: "你不发言别人不知道你怎么想——主动表态比被点名好。" },
        ],
        done: [
            { id: "mx_d1", text: "纪要四件套:决议、待办(含 owner 和 ddl)、争议点、下次同步时间。" },
            { id: "mx_d2", text: "纪要在会议结束 30 分钟内发出——隔夜就模糊了。" },
        ],
    },

    // ===== 邮件专业扩展 =====
    email: {
        ideas: [
            { id: "ex2_i1", text: "邮件 4D 法:删(无关的) / 做(≤2 分钟立刻回) / 委派(不该自己处理) / 延后(标记后专门处理)。" },
            { id: "ex2_i2", text: "回复结构:① 第一句给结论 ② 第二段给理由 ③ 第三段给行动建议——对方未必有耐心读完。" },
            { id: "ex2_i3", text: "Subject 写明白「需要你做什么 + 截止时间」,而不是「关于 XXX」。" },
            { id: "ex2_i4", text: "群发邮件 to/cc/bcc 区分清楚:to 是要回应的人,cc 是要知情的人,bcc 慎用。" },
        ],
        efficiency: [
            { id: "ex2_e1", text: "集中 25-40 分钟批处理,别穿插在其他工作里——切换成本极高。" },
            { id: "ex2_e2", text: "重要的事别用邮件——电话或当面 5 分钟搞定的事,邮件来回 3 天。" },
            { id: "ex2_e3", text: "下午精力低时处理简单邮件,深度回复留到上午专注期。", ctx: "afternoon" },
        ],
        pitfalls: [
            { id: "ex2_p1", text: "情绪化邮件先存草稿,过 10 分钟再读一遍——发出去就收不回来。" },
            { id: "ex2_p2", text: "「请尽快回复」「需要你的支持」之类含糊请求,大概率被推迟——明确「下午 3 点前需要 X」。" },
        ],
        done: [
            { id: "ex2_d1", text: "Inbox 0 或所有需回的都已回复 / 标记 / 委派,不留尾巴。" },
        ],
    },

    // ===== 调研专业扩展 =====
    research: {
        ideas: [
            { id: "rs_xi1", text: "调研先定问题:你想回答什么具体问题?没问题的调研 = 漫无目的的浏览。" },
            { id: "rs_xi2", text: "5 句话总结法——任何一份资料读完,逼自己用 5 句话讲清核心,讲不清就再读。" },
            { id: "rs_xi3", text: "金字塔阅读:摘要 → 结论 → 章节标题 → 决定要不要细读全文。70% 资料只值得扫一眼。" },
            { id: "rs_xi4", text: "对比法:同主题至少看 3 个独立来源,对比一致性和分歧——单一来源容易有偏见。" },
        ],
        efficiency: [
            { id: "rs_xe1", text: "用关键词组合 + 时间限定(过去 2 年)+ 引号精确匹配,搜索效率翻倍。" },
            { id: "rs_xe2", text: "把每篇资料的「核心观点 + 数据 + 我的疑问」记下来——以后写报告直接用。" },
        ],
        pitfalls: [
            { id: "rs_xp1", text: "信息收集过度:超过 5-6 个来源边际收益就很低,该停下来开始整理。" },
            { id: "rs_xp2", text: "把「我读过这本书」当成「我懂这件事」——读过 ≠ 用过 ≠ 懂。" },
        ],
        done: [
            { id: "rs_xd1", text: "形成一页结论:① 原始问题 ② 关键发现(3-5 条) ③ 建议下一步行动。" },
        ],
    },

    // ===== 数据/报表 =====
    data: {
        ideas: [
            { id: "dt_xi1", text: "拿到数据先看:① 行数和列数 ② 缺失值分布 ③ 异常值(min/max) ④ 时间范围。脏数据进 = 垃圾结果出。" },
            { id: "dt_xi2", text: "分析前先写假设:你以为会看到什么模式?有了假设,看到结果才能判断是否意外。" },
            { id: "dt_xi3", text: "可视化先于统计:先画散点图/分布图肉眼扫一遍,再做指标——很多关系眼看就明白了。" },
            { id: "dt_xi4", text: "相关 ≠ 因果——两个数字一起涨可能源自第三个变量,别下因果结论。" },
        ],
        efficiency: [
            { id: "dt_xe1", text: "复用现成模板/脚本,别每次从空 Excel 开始——你的 SQL/Python 脚本是资产。" },
            { id: "dt_xe2", text: "大数据集先在小样本(1% 行)上验证逻辑,跑通了再上全量。" },
        ],
        pitfalls: [
            { id: "dt_xp1", text: "全量出错重跑成本高——开始处理前先备份原始数据。" },
            { id: "dt_xp2", text: "用单一指标下结论(比如平均值)——分布、中位数、95 分位都看一下。" },
        ],
        done: [
            { id: "dt_xd1", text: "结论有数据支撑、能回答开始的问题、关键数字标注口径(同口径才能比)。" },
        ],
    },
};

// ============ 任务建议筛选 ============

/**
 * 查找适合某个任务的建议
 * 返回 { ideas, efficiency, pitfalls, done }
 *
 * 匹配优先级：(kind, stepName) 专用 ⊕ kind 通用 ⊕ default 通用
 * 上下文筛选: 根据 task 当前的 priority/duration/时间窗,过滤 ctx 不匹配的条目
 * 总条数限制: 每个分区不超过 6 条(最重要的优先)
 */
function getSuggestionsFor(task) {
    const result = { ideas: [], efficiency: [], pitfalls: [], done: [] };
    const kind = task.kind || detectKindId(task.title);
    const taskCtx = computeTaskCtx(task);

    // 1. default 通用(扩展+原版)
    pushFiltered(result, SUGGESTIONS_EXT.default, taskCtx);
    pushFiltered(result, SUGGESTIONS.default, taskCtx);

    // 2. kind 通用(扩展+原版)
    if (SUGGESTIONS_EXT[kind]) pushFiltered(result, SUGGESTIONS_EXT[kind], taskCtx, true);
    if (SUGGESTIONS[kind]) pushFiltered(result, SUGGESTIONS[kind], taskCtx, true);

    // 3. 子步骤专用
    const baseSug = SUGGESTIONS[kind];
    if (baseSug && baseSug.steps && task.parentTitle) {
        const m = task.title.match(/·\s*(.+?)(?:[（(].*)?$/);
        const stepName = m ? m[1].trim() : "";
        if (stepName && baseSug.steps[stepName]) {
            pushFiltered(result, baseSug.steps[stepName], taskCtx, true);
        }
    }

    // 4. 限制每分区最多 6 条(避免太长)
    const MAX_PER_SECTION = 6;
    for (const k of ["ideas", "efficiency", "pitfalls", "done"]) {
        // 去重(按 id)
        const seen = new Set();
        result[k] = result[k].filter((item) => {
            if (seen.has(item.id)) return false;
            seen.add(item.id);
            return true;
        }).slice(0, MAX_PER_SECTION);
    }

    return result;
}

/**
 * 计算任务的"上下文标签"列表
 * 用于建议条目的 ctx 筛选
 */
function computeTaskCtx(task) {
    const tags = new Set();

    // 优先级
    if (task.priority === "high") tags.add("high");
    else if (task.priority === "low") tags.add("low");

    // 时长
    const dur = task.duration || 0;
    if (dur >= 45) tags.add("long");
    if (dur < 30) tags.add("short");

    // 时间窗(根据 startMin)
    if (task.startMin != null) {
        if (task.startMin < 12 * 60) tags.add("morning");
        else if (task.startMin >= 13 * 60) tags.add("afternoon");
    }

    // 是否正在进行
    if (task.startMin != null && task.endMin != null && task.date === todayStr() && !task.done) {
        const now = new Date();
        const nowMin = now.getHours() * 60 + now.getMinutes();
        if (nowMin >= task.startMin && nowMin < task.endMin) tags.add("running");
    }

    // 子步骤名(用于 ctx="step:列大纲" 这种)
    if (task.parentTitle) {
        const m = task.title.match(/·\s*(.+?)(?:[（(].*)?$/);
        if (m) tags.add(`step:${m[1].trim()}`);
    }

    return tags;
}

/**
 * 把 src 的建议过滤后追加到 target
 * @param {boolean} prepend kind 专用建议放在 default 前面(更显眼)
 */
function pushFiltered(target, src, ctxTags, prepend = false) {
    if (!src) return;
    const cats = ["ideas", "efficiency", "pitfalls", "done"];
    for (const cat of cats) {
        const arr = src[cat];
        if (!Array.isArray(arr)) continue;
        const filtered = arr.filter((item) => matchesCtx(item.ctx, ctxTags));
        if (prepend) {
            target[cat] = [...filtered, ...target[cat]];
        } else {
            target[cat].push(...filtered);
        }
    }
}

/**
 * ctx 是空表示通用,匹配
 * ctx 是字符串表示需要这个标签
 * ctx 是数组(扩展)表示需要其中任一个标签
 * ctx 是对象 { all: [...] } 表示需要所有标签
 */
function matchesCtx(ctx, tags) {
    if (!ctx) return true;
    if (typeof ctx === "string") return tags.has(ctx);
    if (Array.isArray(ctx)) return ctx.some((c) => tags.has(c));
    if (ctx && typeof ctx === "object") {
        if (Array.isArray(ctx.all)) return ctx.all.every((c) => tags.has(c));
        if (Array.isArray(ctx.any)) return ctx.any.some((c) => tags.has(c));
    }
    return true;
}

function pushAll(target, src, prepend = false) {
    // 兼容旧调用
    pushFiltered(target, src, new Set(), prepend);
}


function load() {
    try {
        const raw = localStorage.getItem(STORAGE_KEY);
        if (!raw) return;
        const data = JSON.parse(raw);
        if (Array.isArray(data.tasks)) state.tasks = data.tasks;
        if (Array.isArray(data.projects)) state.projects = data.projects;
    } catch (e) {
        console.error("数据加载失败", e);
    }
}

function save() {
    try {
        localStorage.setItem(
            STORAGE_KEY,
            JSON.stringify({
                tasks: state.tasks,
                projects: state.projects,
            })
        );
    } catch (e) {
        toast("保存失败：存储空间不足");
    }
}

// ============ 任务操作 ============
function addTask(data) {
    const task = {
        id: uid(),
        title: data.title.trim(),
        desc: data.desc || "",
        date: data.date || todayStr(),
        period: data.period || "unscheduled",
        priority: data.priority || "medium",
        duration: parseInt(data.duration) || 30,
        projectId: data.projectId || "",
        done: false,
        createdAt: new Date().toISOString(),
        completedAt: null,
        // 排程字段
        startMin: null,        // 开始时间（分钟，相对 0 点），null 表示未排程
        endMin: null,
        scheduled: false,      // 是否已被自动排程
        locked: false,         // 用户是否手动锁定
        lockedAt: data.lockedAt ?? null,  // 绝对时间锚（分钟），用于会议这种"必须 X 点开始"的任务
        // 智能拆解相关
        parentTitle: data.parentTitle || "",  // 父任务名称（拆解后子任务用）
        stepIndex: data.stepIndex ?? null,    // 同根子任务的执行顺序，从 0 开始
        kind: data.kind || "",                // 任务类型（meeting/code/doc/...），用于建议匹配
        suggestionsRead: {},                  // 建议勾选状态 { ruleId: true }
    };
    state.tasks.push(task);
    save();
    return task;
}

function updateTask(id, patch) {
    const t = state.tasks.find((x) => x.id === id);
    if (!t) return;
    // 影响排程的字段：duration / date / priority / period
    const affectsSchedule =
        (patch.duration != null && patch.duration !== t.duration) ||
        (patch.date != null && patch.date !== t.date) ||
        (patch.priority != null && patch.priority !== t.priority);
    Object.assign(t, patch);
    if (affectsSchedule && !t.locked) {
        t.startMin = null;
        t.endMin = null;
        t.scheduled = false;
    }
    save();
}

function toggleTask(id) {
    const t = state.tasks.find((x) => x.id === id);
    if (!t) return;
    t.done = !t.done;
    t.completedAt = t.done ? new Date().toISOString() : null;
    save();
}

function deleteTask(id) {
    state.tasks = state.tasks.filter((t) => t.id !== id);
    save();
}

/**
 * 动画化删除任务：先播淡出动画再删数据
 */
function animateRemoveTask(id) {
    // 找到所有该 id 的视觉元素（可能在多个视图）
    const items = document.querySelectorAll(`[data-id="${CSS.escape(id)}"]`);
    if (items.length === 0) {
        deleteTask(id);
        render();
        return;
    }
    items.forEach((el) => el.classList.add("removing"));
    // 等动画结束后再清理数据并重渲染
    setTimeout(() => {
        deleteTask(id);
        render();
    }, 200);
}

function addProject(name, color) {
    const p = { id: uid(), name: name.trim(), color };
    state.projects.push(p);
    save();
    return p;
}

function deleteProject(id) {
    state.projects = state.projects.filter((p) => p.id !== id);
    // 从任务中解绑
    state.tasks.forEach((t) => {
        if (t.projectId === id) t.projectId = "";
    });
    save();
}

function findProject(id) {
    return state.projects.find((p) => p.id === id);
}

// ============ 渲染：今日 ============
function renderToday() {
    const today = todayStr();
    const todayTasks = state.tasks.filter((t) => t.date === today);

    const empty = $("#todayEmpty");
    const timelinePane = $("#pane-timeline");
    const groupedPane = $("#pane-grouped");
    const tabs = $(".today-tabs");

    if (todayTasks.length === 0) {
        empty.style.display = "block";
        timelinePane.style.display = "none";
        groupedPane.style.display = "none";
        tabs.style.display = "none";
    } else {
        empty.style.display = "none";
        tabs.style.display = "flex";
        // pane 显示由 today-tab 控制（保留 active class 控制可见）
        timelinePane.style.display = "";
        groupedPane.style.display = "";
    }

    // 1. 渲染分组视图（保留原逻辑）
    const periods = ["morning", "afternoon", "evening", "unscheduled"];
    const lists = {
        morning: $("#listMorning"),
        afternoon: $("#listAfternoon"),
        evening: $("#listEvening"),
        unscheduled: $("#listUnscheduled"),
    };
    const counts = {
        morning: $("#countMorning"),
        afternoon: $("#countAfternoon"),
        evening: $("#countEvening"),
        unscheduled: $("#countUnscheduled"),
    };
    periods.forEach((p) => {
        const list = todayTasks.filter((t) => t.period === p);
        list.sort((a, b) => {
            if (a.done !== b.done) return a.done ? 1 : -1;
            const order = { high: 0, medium: 1, low: 2 };
            return order[a.priority] - order[b.priority];
        });
        lists[p].innerHTML = list.map(taskItemHTML).join("");
        counts[p].textContent = list.length;
    });

    // 2. 渲染时间线视图
    renderTimeline(todayTasks);

    // 3. 今日进度
    const done = todayTasks.filter((t) => t.done).length;
    const pct = todayTasks.length === 0 ? 0 : Math.round((done / todayTasks.length) * 100);
    const ring = $("#todayRing");
    // SVG 半径 22 → 周长 ≈ 138.23
    const circ = 2 * Math.PI * 22;
    ring.style.strokeDasharray = circ;
    ring.style.strokeDashoffset = circ - (circ * pct) / 100;
    tweenNumber($("#todayProgress"), pct, "%");

    // 4. 鼓励文案
    const subtitle = $("#todaySubtitle");
    if (todayTasks.length === 0) {
        subtitle.textContent = "稳步推进，专注当下";
    } else if (done === todayTasks.length) {
        subtitle.textContent = "今日全部完成";
    } else if (pct >= 50) {
        subtitle.textContent = `已完成 ${done}/${todayTasks.length}`;
    } else {
        subtitle.textContent = `${todayTasks.length - done} 项待完成`;
    }
}

/**
 * 渲染时间线
 */
function renderTimeline(todayTasks) {
    const container = $("#timeline");
    const overflowSection = $("#overflowTasks");
    const overflowList = $("#listOverflow");

    // 已完成的不进时间线主体（避免占视觉空间），单独说明
    const scheduled = todayTasks
        .filter((t) => t.startMin != null && t.endMin != null)
        .sort((a, b) => a.startMin - b.startMin);

    const unscheduled = todayTasks.filter(
        (t) => !t.done && (t.startMin == null || t.endMin == null)
    );

    // 没有任何任务排过程：给个引导
    if (scheduled.length === 0) {
        container.innerHTML = `
            <div class="timeline-empty">
                <div class="empty-icon">
                    <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg>
                </div>
                <h3 style="color:var(--text);margin-bottom:6px;font-size:15px;font-weight:500;">还没有排程</h3>
                <p style="font-size:13px;">点击右上角 <strong>智能排程</strong>，按 8:00-17:00 自动安排今日任务</p>
            </div>
        `;
        // 未排入任务（如果有）放底部
        if (unscheduled.length > 0) {
            overflowSection.style.display = "block";
            overflowSection.querySelector("h3").textContent = "待排程任务";
            overflowSection.querySelector(".hint").textContent =
                "这些任务还没有具体时间，点击智能排程或在分组视图调整。";
            overflowList.innerHTML = unscheduled.map(taskItemHTML).join("");
        } else {
            overflowSection.style.display = "none";
        }
        return;
    }

    // 当前时间（分钟），用于高亮"现在"
    const now = new Date();
    const nowMin = now.getHours() * 60 + now.getMinutes();
    const isTodayDate = formatDate(now) === todayStr();

    // 生成时间线行
    const rows = [];

    // 起点
    rows.push(`
        <div class="timeline-marker">
            <span class="timeline-dot"></span>
            <span style="margin-left:4px;">工作日开始 · ${minToHM(SCHEDULE.workStart)}</span>
        </div>
    `);

    let cursor = SCHEDULE.workStart;
    let lunchInserted = false;

    for (const t of scheduled) {
        // 如果还没插入过午休，并且这个任务从下午开始，先插一行午休
        if (!lunchInserted && t.startMin >= SCHEDULE.lunchEnd) {
            rows.push(renderLunch());
            lunchInserted = true;
            cursor = Math.max(cursor, SCHEDULE.lunchEnd);
        }

        // 空闲间隔
        if (t.startMin > cursor + 5) {
            const gap = t.startMin - cursor;
            rows.push(`
                <div class="timeline-row">
                    <span class="timeline-time">${minToHM(cursor)}</span>
                    <div class="timeline-gap">空闲 ${gap} 分钟</div>
                </div>
            `);
        }

        // 是否"正在进行"
        const isNow = isTodayDate && nowMin >= t.startMin && nowMin < t.endMin && !t.done;

        rows.push(renderTaskRow(t, isNow));
        cursor = t.endMin;
    }

    // 任务全部排在午休前但没插过午休
    if (!lunchInserted && cursor <= SCHEDULE.lunchStart) {
        rows.push(renderLunch());
    }

    // 终点
    rows.push(`
        <div class="timeline-marker">
            <span class="timeline-dot"></span>
            <span style="margin-left:4px;">工作日结束 · ${minToHM(SCHEDULE.workEnd)}</span>
        </div>
    `);

    container.innerHTML = rows.join("");

    // 给所有时间线行加错位 delay，stagger 出现
    container.querySelectorAll(".timeline-row, .timeline-marker").forEach((el, i) => {
        el.style.animationDelay = `${i * 25}ms`;
    });

    // 渲染未排入区域（包括没排程的 + 排程溢出的）
    if (unscheduled.length > 0) {
        overflowSection.style.display = "block";
        // 区分溢出与待排程
        const overflowOnly = unscheduled.filter((t) => t.scheduled === false && t.startMin == null);
        const hasOverflow = overflowOnly.length > 0;
        overflowSection.querySelector("h3").textContent = hasOverflow
            ? "未排入工作时间"
            : "待排程任务";
        overflowSection.querySelector(".hint").textContent = hasOverflow
            ? "这些任务超出了今日 8:00-17:00 的可用时间，可以缩短时长，或改到其他天。"
            : "这些任务还没有具体时间，点击智能排程自动分配。";
        overflowList.innerHTML = unscheduled.map(taskItemHTML).join("");
    } else {
        overflowSection.style.display = "none";
    }
}

function renderLunch() {
    return `
        <div class="timeline-row lunch">
            <span class="timeline-time">${minToHM(SCHEDULE.lunchStart)}</span>
            <span class="timeline-dot"></span>
            <div class="timeline-lunch">
                午休 · ${minToHM(SCHEDULE.lunchStart)} - ${minToHM(SCHEDULE.lunchEnd)}
            </div>
        </div>
    `;
}

function renderTaskRow(t, isNow) {
    const proj = findProject(t.projectId);
    const projTag = proj
        ? `<span class="task-tag" style="--tag-color:${proj.color}">${escapeHTML(proj.name)}</span>`
        : "";
    const cls = [
        "timeline-row",
        t.priority,
        t.done ? "done" : "",
        isNow ? "now" : "",
    ]
        .filter(Boolean)
        .join(" ");
    return `
        <div class="${cls}" data-id="${t.id}">
            <span class="timeline-time">${minToHM(t.startMin)}</span>
            <span class="timeline-dot"></span>
            <div class="timeline-card ${t.priority}">
                <button class="task-check ${t.done ? "checked" : ""}" data-action="toggle" aria-label="完成"></button>
                <div class="task-body">
                    <div class="task-title">${escapeHTML(t.title)}</div>
                    <div class="task-meta">
                        <span class="timeline-range">${minToHM(t.startMin)}–${minToHM(t.endMin)}</span>
                        <span>${t.duration} 分钟</span>
                        ${projTag}
                        ${isNow ? '<span class="now-badge">进行中</span>' : ""}
                    </div>
                </div>
                <div class="task-actions">
                    <button title="编辑" data-action="edit" aria-label="编辑">${ICONS.edit}</button>
                    <button title="删除" class="del" data-action="delete" aria-label="删除">${ICONS.trash}</button>
                </div>
            </div>
        </div>
    `;
}

function taskItemHTML(t) {
    const proj = findProject(t.projectId);
    const projTag = proj
        ? `<span class="task-tag" style="--tag-color:${proj.color}">${escapeHTML(proj.name)}</span>`
        : "";
    return `
        <li class="task-item ${t.done ? "done" : ""}" data-id="${t.id}">
            <div class="task-priority ${t.priority}"></div>
            <button class="task-check ${t.done ? "checked" : ""}" data-action="toggle" aria-label="完成"></button>
            <div class="task-body">
                <div class="task-title">${escapeHTML(t.title)}</div>
                <div class="task-meta">
                    <span>${t.duration} 分钟</span>
                    <span>${priorityLabel(t.priority)}优先级</span>
                    ${projTag}
                    ${t.desc ? `<span class="task-desc">${escapeHTML(t.desc).slice(0, 40)}${t.desc.length > 40 ? "…" : ""}</span>` : ""}
                </div>
            </div>
            <div class="task-actions">
                <button title="编辑" data-action="edit" aria-label="编辑">${ICONS.edit}</button>
                <button title="删除" class="del" data-action="delete" aria-label="删除">${ICONS.trash}</button>
            </div>
        </li>
    `;
}

function escapeHTML(s) {
    return String(s)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

// ============ 渲染：周视图 ============
function renderWeek() {
    const grid = $("#weekGrid");
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    // 找到本周一
    const day = today.getDay();
    const diff = day === 0 ? -6 : 1 - day;
    const monday = new Date(today);
    monday.setDate(today.getDate() + diff + state.weekOffset * 7);

    const days = [];
    for (let i = 0; i < 7; i++) {
        const d = new Date(monday);
        d.setDate(monday.getDate() + i);
        days.push(d);
    }

    $("#weekRange").textContent =
        `${monday.getMonth() + 1}.${monday.getDate()} - ${days[6].getMonth() + 1}.${days[6].getDate()}`;

    const todayKey = formatDate(today);

    grid.innerHTML = days
        .map((d) => {
            const key = formatDate(d);
            const dayTasks = state.tasks.filter((t) => t.date === key);
            dayTasks.sort((a, b) => {
                if (a.done !== b.done) return a.done ? 1 : -1;
                const order = { high: 0, medium: 1, low: 2 };
                return order[a.priority] - order[b.priority];
            });
            const isToday = key === todayKey;
            const isWeekend = d.getDay() === 0 || d.getDay() === 6;
            return `
                <div class="day-card ${isToday ? "today" : ""} ${isWeekend ? "weekend" : ""}">
                    <div class="day-header">
                        <span class="day-name">${weekdayName(d.getDay())}</span>
                        <span class="day-num">${d.getDate()}</span>
                    </div>
                    <div class="day-tasks">
                        ${dayTasks
                            .map(
                                (t) => `
                            <div class="day-task ${t.priority} ${t.done ? "done" : ""}" data-id="${t.id}" data-action="edit">
                                ${escapeHTML(t.title)}
                            </div>
                        `
                            )
                            .join("")}
                    </div>
                    <div class="day-add" data-date="${key}">+ 添加</div>
                </div>
            `;
        })
        .join("");
}

// ============ 渲染：所有任务 ============
function renderAll() {
    const search = $("#searchInput").value.toLowerCase().trim();
    const status = $("#filterStatus").value;
    const priority = $("#filterPriority").value;
    const project = $("#filterProject").value;

    let list = [...state.tasks];
    if (search) list = list.filter((t) => t.title.toLowerCase().includes(search) || t.desc.toLowerCase().includes(search));
    if (status === "pending") list = list.filter((t) => !t.done);
    if (status === "done") list = list.filter((t) => t.done);
    if (priority !== "all") list = list.filter((t) => t.priority === priority);
    if (project !== "all") list = list.filter((t) => t.projectId === project);

    list.sort((a, b) => {
        if (a.done !== b.done) return a.done ? 1 : -1;
        if (a.date !== b.date) return a.date < b.date ? -1 : 1;
        const order = { high: 0, medium: 1, low: 2 };
        return order[a.priority] - order[b.priority];
    });

    // 批量选择条
    const bulkBar = $("#bulkBar");
    const allTaskList = $("#allTaskList");
    if (state.selectMode) {
        if (bulkBar) bulkBar.style.display = "flex";
        if (allTaskList) allTaskList.classList.add("select-mode");
    } else {
        if (bulkBar) bulkBar.style.display = "none";
        if (allTaskList) allTaskList.classList.remove("select-mode");
    }

    const container = $("#allTaskList");
    if (list.length === 0) {
        container.innerHTML = `<li class="empty-row">没有匹配的任务</li>`;
    } else {
        container.innerHTML = list
            .map((t) => {
                const proj = findProject(t.projectId);
                const projTag = proj
                    ? `<span class="task-tag" style="--tag-color:${proj.color}">${escapeHTML(proj.name)}</span>`
                    : "";
                const isSelected = state.selectedIds.has(t.id);
                const selectBox = state.selectMode
                    ? `<button class="task-select ${isSelected ? "selected" : ""}" data-action="select" aria-label="选择"></button>`
                    : "";
                return `
                    <li class="task-item ${t.done ? "done" : ""} ${isSelected ? "selected" : ""}" data-id="${t.id}">
                        ${selectBox}
                        <div class="task-priority ${t.priority}"></div>
                        <button class="task-check ${t.done ? "checked" : ""}" data-action="toggle" aria-label="完成"></button>
                        <div class="task-body">
                            <div class="task-title">${escapeHTML(t.title)}</div>
                            <div class="task-meta">
                                <span>${t.date}</span>
                                <span>${periodLabel(t.period)}</span>
                                <span>${t.duration} 分钟</span>
                                <span>${priorityLabel(t.priority)}优先级</span>
                                ${projTag}
                            </div>
                        </div>
                        <div class="task-actions">
                            <button title="编辑" data-action="edit" aria-label="编辑">${ICONS.edit}</button>
                            <button title="删除" class="del" data-action="delete" aria-label="删除">${ICONS.trash}</button>
                        </div>
                    </li>
                `;
            })
            .join("");
    }

    // 更新批量信息
    updateBulkBar(list);

    // 更新项目筛选下拉
    refreshProjectSelects();
}

// 更新批量操作栏的状态(已选 N 项 / 按钮可用性 / 全选 checkbox 状态)
function updateBulkBar(visibleList) {
    const visibleIds = new Set((visibleList || []).map((t) => t.id));
    // 只统计当前可见的所选(过滤后被隐藏的不算)
    let selectedVisible = 0;
    state.selectedIds.forEach((id) => { if (visibleIds.has(id)) selectedVisible++; });

    const countEl = $("#bulkCount");
    if (countEl) countEl.textContent = `已选 ${selectedVisible} 项`;

    const hasSelection = selectedVisible > 0;
    ["bulkDoneBtn", "bulkUndoneBtn", "bulkDeleteBtn"].forEach((id) => {
        const btn = $("#" + id);
        if (btn) btn.disabled = !hasSelection;
    });

    // 全选 checkbox 状态: 已选 == 可见总数 → 选中, 部分 → indeterminate, 0 → 未选
    const checkAll = $("#bulkSelectAll");
    if (checkAll) {
        if (visibleList && visibleList.length > 0 && selectedVisible === visibleList.length) {
            checkAll.checked = true; checkAll.indeterminate = false;
        } else if (selectedVisible > 0) {
            checkAll.checked = false; checkAll.indeterminate = true;
        } else {
            checkAll.checked = false; checkAll.indeterminate = false;
        }
    }
}

// 进入/退出选择模式
function toggleSelectMode(enable) {
    state.selectMode = enable !== undefined ? enable : !state.selectMode;
    if (!state.selectMode) state.selectedIds.clear();
    render();
}

// ============ 渲染：项目 ============
function renderProjects() {
    const grid = $("#projectGrid");
    if (state.projects.length === 0) {
        grid.innerHTML = `
            <div class="empty-state" style="grid-column:1/-1;">
                <div class="empty-icon">
                    <svg width="36" height="36" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>
                </div>
                <h3>还没有项目</h3>
                <p>把相关任务归类到项目，能更清楚看到整体进展</p>
            </div>
        `;
        return;
    }
    grid.innerHTML = state.projects
        .map((p) => {
            const tasks = state.tasks.filter((t) => t.projectId === p.id);
            const done = tasks.filter((t) => t.done).length;
            const pct = tasks.length === 0 ? 0 : Math.round((done / tasks.length) * 100);
            return `
                <div class="project-card" data-id="${p.id}">
                    <div class="color-bar" style="background:${p.color}"></div>
                    <div class="project-name">
                        <span>${escapeHTML(p.name)}</span>
                        <button class="project-del" data-action="delete-project" title="删除" aria-label="删除项目">${ICONS.trash}</button>
                    </div>
                    <div class="project-meta">${tasks.length} 任务 · 已完成 ${done}</div>
                    <div class="project-progress">
                        <div class="fill" style="width:${pct}%;background:${p.color}"></div>
                    </div>
                    <div class="project-percent">${pct}%</div>
                </div>
            `;
        })
        .join("");
}

// ============ 渲染：统计 ============
function renderStats() {
    const total = state.tasks.length;
    const done = state.tasks.filter((t) => t.done).length;
    const rate = total === 0 ? 0 : Math.round((done / total) * 100);
    const today = todayStr();
    const todayDone = state.tasks.filter((t) => t.done && t.date === today).length;

    tweenNumber($("#statTotal"), total);
    tweenNumber($("#statDone"), done);
    tweenNumber($("#statRate"), rate, "%");
    tweenNumber($("#statTodayDone"), todayDone);

    // 近 14 天柱图
    const chart = $("#barChart");
    const days = [];
    const counts = [];
    for (let i = 13; i >= 0; i--) {
        const d = new Date();
        d.setDate(d.getDate() - i);
        const key = formatDate(d);
        days.push(`${d.getMonth() + 1}/${d.getDate()}`);
        counts.push(
            state.tasks.filter((t) => t.done && t.completedAt && t.completedAt.slice(0, 10) === key).length
        );
    }
    const max = Math.max(...counts, 1);
    chart.innerHTML = days
        .map((d, i) => {
            const h = (counts[i] / max) * 100;
            return `
                <div class="bar" style="height:${Math.max(h, 4)}%; animation-delay:${i * 30}ms;" title="${d}: ${counts[i]} 个">
                    ${counts[i] > 0 ? `<span class="bar-value">${counts[i]}</span>` : ""}
                    <span class="bar-label">${d}</span>
                </div>
            `;
        })
        .join("");

    // 项目分布
    const projStats = $("#projectStats");
    if (state.projects.length === 0) {
        projStats.innerHTML = `<p style="color:var(--text-muted);text-align:center;padding:20px;">还没有项目数据</p>`;
    } else {
        const maxCount = Math.max(...state.projects.map((p) => state.tasks.filter((t) => t.projectId === p.id).length), 1);
        projStats.innerHTML = state.projects
            .map((p) => {
                const tCount = state.tasks.filter((t) => t.projectId === p.id).length;
                const w = (tCount / maxCount) * 100;
                return `
                    <div class="proj-stat-row">
                        <div class="proj-stat-name">${escapeHTML(p.name)}</div>
                        <div class="proj-stat-bar">
                            <div class="proj-stat-fill" style="width:${w}%;background:${p.color}"></div>
                        </div>
                        <div class="proj-stat-num">${tCount} 个</div>
                    </div>
                `;
            })
            .join("");
    }
}

// ============ 连续打卡天数 ============
function calcStreak() {
    // 获取所有有完成任务的日期
    const doneDates = new Set(
        state.tasks
            .filter((t) => t.done && t.completedAt)
            .map((t) => t.completedAt.slice(0, 10))
    );
    if (doneDates.size === 0) return 0;

    let streak = 0;
    const d = new Date();
    d.setHours(0, 0, 0, 0);

    // 今天没完成的话，从昨天开始算
    if (!doneDates.has(formatDate(d))) {
        d.setDate(d.getDate() - 1);
    }

    while (doneDates.has(formatDate(d))) {
        streak++;
        d.setDate(d.getDate() - 1);
    }
    return streak;
}

function renderStreak() {
    tweenNumber($("#streakDays"), calcStreak());
}

// ============ 总渲染入口 ============
function render() {
    // 当前日期
    const now = new Date();
    const week = ["日", "一", "二", "三", "四", "五", "六"];
    $("#currentDate").textContent =
        `${now.getFullYear()}年${now.getMonth() + 1}月${now.getDate()}日 周${week[now.getDay()]}`;
    $("#todayTitle").textContent = `今日计划 · ${now.getMonth() + 1}月${now.getDate()}日`;

    if (state.currentView === "today") renderToday();
    else if (state.currentView === "week") renderWeek();
    else if (state.currentView === "all") renderAll();
    else if (state.currentView === "projects") renderProjects();
    else if (state.currentView === "stats") renderStats();

    renderStreak();
    refreshProjectSelects();
}

function refreshProjectSelects() {
    const opts =
        '<option value="">无</option>' +
        state.projects.map((p) => `<option value="${p.id}">${escapeHTML(p.name)}</option>`).join("");
    const filterOpts =
        '<option value="all">全部项目</option>' +
        state.projects.map((p) => `<option value="${p.id}">${escapeHTML(p.name)}</option>`).join("");
    const taskProj = $("#taskProject");
    const filterProj = $("#filterProject");
    if (taskProj) {
        const current = taskProj.value;
        taskProj.innerHTML = opts;
        taskProj.value = current;
    }
    if (filterProj) {
        const current = filterProj.value;
        filterProj.innerHTML = filterOpts;
        filterProj.value = current || "all";
    }
}

// ============ 视图切换 ============
function switchView(name) {
    state.currentView = name;
    $$(".nav-item").forEach((b) => b.classList.toggle("active", b.dataset.view === name));
    $$(".view").forEach((v) => v.classList.toggle("active", v.id === `view-${name}`));
    render();
}

// ============ 弹窗 ============
function openTaskModal(taskId, defaults = {}) {
    const modal = $("#taskModal");
    const title = $("#taskModalTitle");
    const form = $("#taskForm");
    form.reset();

    refreshProjectSelects();

    if (taskId) {
        const t = state.tasks.find((x) => x.id === taskId);
        if (!t) return;
        title.textContent = "编辑任务";
        $("#taskId").value = t.id;
        $("#taskTitle").value = t.title;
        $("#taskDesc").value = t.desc || "";
        $("#taskDate").value = t.date;
        $("#taskPeriod").value = t.period;
        $("#taskPriority").value = t.priority;
        $("#taskDuration").value = t.duration;
        $("#taskProject").value = t.projectId || "";
    } else {
        title.textContent = "新建任务";
        $("#taskId").value = "";
        $("#taskDate").value = defaults.date || todayStr();
        $("#taskPeriod").value = defaults.period || "unscheduled";
        $("#taskPriority").value = "medium";
        $("#taskDuration").value = 30;
    }
    modal.classList.add("show");
    setTimeout(() => $("#taskTitle").focus(), 50);
}

function openProjectModal() {
    const modal = $("#projectModal");
    $("#projectForm").reset();
    state.selectedColor = "#5b8def";
    $$("#colorPicker span").forEach((s) =>
        s.classList.toggle("selected", s.dataset.color === state.selectedColor)
    );
    modal.classList.add("show");
    setTimeout(() => $("#projectName").focus(), 50);
}

// ============ 智能排程对话框 ============
let planPreviewTimer = null;

function openPlanModal() {
    const modal = $("#planModal");
    $("#planInput").value = "";
    $("#planMergeChk").checked = true;
    $("#planPreview").style.display = "none";
    $("#planPreviewList").innerHTML = "";
    modal.classList.add("show");
    setTimeout(() => $("#planInput").focus(), 50);
}

// 预览生成的 token,用于异步取消(防止旧请求覆盖新结果)
let planPreviewToken = 0;

async function updatePlanPreview() {
    const input = $("#planInput").value.trim();
    const previewBox = $("#planPreview");
    const list = $("#planPreviewList");
    const titleEl = previewBox?.querySelector(".plan-preview-title");

    if (!input) {
        previewBox.style.display = "none";
        return;
    }

    const myToken = ++planPreviewToken;

    // 启用 AI 时:先显示 loading,异步调 AI 真实拆解
    if (aiAvailable()) {
        previewBox.style.display = "block";
        if (titleEl) titleEl.innerHTML = '<span class="plan-pv-loading">⚡ AI 正在拆解...</span>';
        list.innerHTML = `
            <li class="plan-pv-skel"><div class="ds-skel ds-skel-l"></div></li>
            <li class="plan-pv-skel"><div class="ds-skel ds-skel-l"></div></li>
            <li class="plan-pv-skel"><div class="ds-skel ds-skel-l"></div></li>
        `;

        try {
            const aiResult = await aiPlanFromText(input);
            // 检查 token: 用户输入又变了就丢弃旧结果
            if (myToken !== planPreviewToken) return;

            if (aiResult && aiResult.tasks && aiResult.tasks.length > 0) {
                if (titleEl) titleEl.innerHTML = '⚡ AI 拆解结果 <span class="plan-pv-source">由 AI 智能拆解</span>';
                renderPreviewList(list, aiResult.tasks);
            } else {
                // AI 拆不出 → 提示用户输入可能不是任务,或允许回退
                if (titleEl) titleEl.innerHTML = '⚠ AI 未能识别出任务';
                list.innerHTML = `
                    <li class="plan-pv-empty">
                        看起来这段内容更像是描述性资料,而不是"今天要做的事"。<br>
                        试试直接写动作,例如:<br>
                        <em>"读完 C++ Primer 第 7 章 类,做 7.1.4 节练习,整理 m_ 前缀变量笔记"</em>
                    </li>
                `;
            }
        } catch (e) {
            if (myToken !== planPreviewToken) return;
            if (titleEl) titleEl.textContent = "AI 调用失败,已用本地规则:";
            renderPreviewWithRule(list, input);
        }
        return;
    }

    // 没启用 AI: 走规则版
    if (titleEl) titleEl.textContent = "即将创建的任务";
    renderPreviewWithRule(list, input);
}

function renderPreviewWithRule(list, input) {
    const previewBox = $("#planPreview");
    const { tasks } = planFromText(input);
    if (tasks.length === 0) {
        previewBox.style.display = "none";
        return;
    }
    previewBox.style.display = "block";
    renderPreviewList(list, tasks);
}

function renderPreviewList(list, tasks) {
    // 按 parentTitle 分组展示
    const groups = new Map();
    for (const t of tasks) {
        const key = t.parentTitle || `__solo_${t.title}`;
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(t);
    }

    const html = [...groups.values()]
        .map((group) => {
            const head = group[0].parentTitle;
            if (head) {
                const sub = group
                    .map((t) => {
                        const stepName = t.title.split("·").pop().trim();
                        const lockHint = t.lockedAt != null
                            ? `<span class="plan-pv-lock">🔒 ${minToHM(t.lockedAt)}</span>`
                            : "";
                        return `<li><span class="plan-pv-step">${escapeHTML(stepName)}</span><span class="plan-pv-dur">${t.duration} 分</span>${lockHint}</li>`;
                    })
                    .join("");
                const totalDur = group.reduce((s, t) => s + t.duration, 0);
                return `
                    <li class="plan-pv-group">
                        <div class="plan-pv-head">
                            <span class="plan-pv-parent ${group[0].priority}">${escapeHTML(head)}</span>
                            <span class="plan-pv-total">共 ${group.length} 步 · ${totalDur} 分</span>
                        </div>
                        <ul class="plan-pv-sub">${sub}</ul>
                    </li>
                `;
            } else {
                const t = group[0];
                const lockHint = t.lockedAt != null
                    ? `<span class="plan-pv-lock">🔒 ${minToHM(t.lockedAt)}</span>`
                    : "";
                return `
                    <li class="plan-pv-solo">
                        <span class="plan-pv-parent ${t.priority}">${escapeHTML(t.title)}</span>
                        <span class="plan-pv-dur">${t.duration} 分</span>
                        ${lockHint}
                    </li>
                `;
            }
        })
        .join("");

    list.innerHTML = html;
}

/**
 * 执行解析+排程：可选输入文本和合并已有任务开关
 * 优先用 AI,失败时回退规则版
 */
async function runPlanAndSchedule({ input = "", merge = true } = {}) {
    const today = todayStr();

    let createdCount = 0;
    let parsedTasks = [];
    let usedAi = false;

    if (input) {
        let result = null;

        // 先试 AI
        if (aiAvailable()) {
            const planBtn = $("#planRunBtn");
            const originalText = planBtn?.textContent;
            if (planBtn) { planBtn.textContent = "AI 解析中..."; planBtn.disabled = true; }
            try {
                result = await aiPlanFromText(input);
                if (result) usedAi = true;
            } finally {
                if (planBtn) { planBtn.textContent = originalText; planBtn.disabled = false; }
            }
        }

        // AI 失败或未启用 → 规则版
        if (!result && aiState.fallback !== false) {
            result = planFromText(input);
        }

        parsedTasks = result?.tasks || [];

        if (parsedTasks.length === 0) {
            toast("没有识别出任务，请换种方式描述", "warning");
            return false;
        }

        // 处理合并选项：如果不勾选合并，先删除今日所有未完成任务
        if (!merge) {
            state.tasks = state.tasks.filter(
                (t) => !(t.date === today && !t.done)
            );
        }

        // 创建新任务
        for (const t of parsedTasks) {
            addTask({
                title: t.title,
                date: today,
                period: "unscheduled",
                priority: t.priority,
                duration: t.duration,
                parentTitle: t.parentTitle,
                stepIndex: t.stepIndex,
                kind: t.kind,
                lockedAt: t.lockedAt,
            });
            createdCount++;
        }
    }

    // 检查今日是否有任务可排
    const dayTasks = state.tasks.filter((t) => t.date === today && !t.done);
    if (dayTasks.length === 0) {
        toast("今天还没有待办任务", "info");
        return false;
    }

    // 整体重排：清掉所有未锁定任务的时间窗后再 autoSchedule
    state.tasks
        .filter((t) => t.date === today && !t.locked)
        .forEach((t) => {
            t.startMin = null;
            t.endMin = null;
            t.scheduled = false;
        });

    const r = autoSchedule(today);

    // 提示
    let msg = "";
    if (createdCount > 0) {
        msg = `${usedAi ? "🤖 AI " : ""}已添加 ${createdCount} 个任务,排入 ${r.scheduled} 个`;
    } else {
        msg = `已为 ${r.scheduled} 个任务安排时间`;
    }
    if (r.overflow > 0) msg += `,${r.overflow} 个超出工作时间`;
    toast(msg, r.overflow > 0 ? "warning" : "success");

    switchTodayTab("timeline");
    render();
    return true;
}

// ============ 任务建议抽屉 ============
const drawerState = {
    taskId: null,
    timer: null,
};

function openTaskDrawer(taskId) {
    const task = state.tasks.find((t) => t.id === taskId);
    if (!task) return;

    // 切换：再次点同一个 → 关闭
    if (drawerState.taskId === taskId) {
        closeTaskDrawer();
        return;
    }

    drawerState.taskId = taskId;
    renderTaskDrawer();
    $("#taskDrawer").classList.add("open");
    $("#drawerOverlay").classList.add("show");
    document.body.classList.add("drawer-open");

    // 启动每分钟刷新（用于"进行中"倒计时）
    if (drawerState.timer) clearInterval(drawerState.timer);
    drawerState.timer = setInterval(() => {
        if (drawerState.taskId) renderTaskDrawer();
    }, 30000);
}

function closeTaskDrawer() {
    drawerState.taskId = null;
    $("#taskDrawer").classList.remove("open");
    $("#drawerOverlay").classList.remove("show");
    document.body.classList.remove("drawer-open");
    if (drawerState.timer) {
        clearInterval(drawerState.timer);
        drawerState.timer = null;
    }
}

function renderTaskDrawer() {
    const task = state.tasks.find((t) => t.id === drawerState.taskId);
    if (!task) {
        closeTaskDrawer();
        return;
    }

    // 标题与元信息
    $("#drawerTitle").textContent = task.title;
    const proj = findProject(task.projectId);
    const metaParts = [];
    if (task.startMin != null && task.endMin != null) {
        metaParts.push(`<span class="dm-time">${minToHM(task.startMin)}–${minToHM(task.endMin)}</span>`);
    }
    metaParts.push(`<span class="dm-dur">${task.duration} 分钟</span>`);
    metaParts.push(`<span class="dm-prio dm-prio-${task.priority}">${priorityLabel(task.priority)}优先级</span>`);
    if (proj) {
        metaParts.push(`<span class="dm-tag" style="--tag-color:${proj.color}">${escapeHTML(proj.name)}</span>`);
    }
    $("#drawerMeta").innerHTML = metaParts.join("");

    // 进行中倒计时
    const progBar = $("#drawerProgress");
    if (
        !task.done &&
        task.startMin != null &&
        task.endMin != null &&
        task.date === todayStr()
    ) {
        const now = new Date();
        const nowMin = now.getHours() * 60 + now.getMinutes();
        if (nowMin >= task.startMin && nowMin < task.endMin) {
            const remain = task.endMin - nowMin;
            const total = task.endMin - task.startMin;
            const passed = total - remain;
            const pct = Math.round((passed / total) * 100);
            progBar.innerHTML = `
                <div class="dp-row">
                    <span class="dp-dot"></span>
                    <span class="dp-label">进行中</span>
                    <span class="dp-remain">剩余 ${remain} 分钟</span>
                </div>
                <div class="dp-bar"><div class="dp-fill" style="width:${pct}%"></div></div>
            `;
            progBar.style.display = "block";
        } else if (nowMin < task.startMin) {
            const wait = task.startMin - nowMin;
            progBar.innerHTML = `
                <div class="dp-row">
                    <span class="dp-label dp-pending">${wait} 分钟后开始</span>
                </div>
            `;
            progBar.style.display = "block";
        } else {
            progBar.style.display = "none";
        }
    } else {
        progBar.style.display = "none";
    }

    // 同根任务跳转
    let siblings = "";
    if (task.parentTitle) {
        const sibs = state.tasks
            .filter((t) => t.date === task.date && t.parentTitle === task.parentTitle)
            .sort((a, b) => (a.stepIndex ?? 0) - (b.stepIndex ?? 0));
        if (sibs.length > 1) {
            const items = sibs
                .map((t) => {
                    const stepName = t.title.split("·").pop().trim();
                    const isCur = t.id === task.id;
                    return `
                        <button class="ds-sib ${isCur ? "current" : ""} ${t.done ? "done" : ""}" data-sib-id="${t.id}">
                            <span class="ds-sib-num">${(t.stepIndex ?? 0) + 1}</span>
                            <span class="ds-sib-name">${escapeHTML(stepName)}</span>
                            ${t.done ? '<span class="ds-sib-tick">✓</span>' : ""}
                        </button>
                    `;
                })
                .join("");
            siblings = `
                <section class="ds-section ds-siblings">
                    <h4><span class="ds-icon">🧩</span>${escapeHTML(task.parentTitle)}（共 ${sibs.length} 步）</h4>
                    <div class="ds-sib-list">${items}</div>
                </section>
            `;
        }
    }
    drawerState.siblingsHtml = siblings;

    // 建议内容渲染策略:
    //   - 启用 AI: 先显示 loading 占位,异步获取 AI 内容后整体替换。AI 失败才回退规则版
    //   - 没启用 AI: 直接显示规则版
    if (aiAvailable()) {
        renderDrawerLoading(task);
        const taskIdSnap = task.id;
        aiSuggestionsFor(task).then((aiSug) => {
            if (drawerState.taskId !== taskIdSnap) return;
            if (aiSug) {
                renderDrawerSuggestions(task, aiSug, "ai");
            } else if (aiState.fallback !== false) {
                // AI 失败 → 回退规则版,但加显著标识
                const ruleSug = getSuggestionsFor(task);
                renderDrawerSuggestions(task, ruleSug, "rule-fallback");
            } else {
                renderDrawerError(task);
            }
        });
    } else {
        const ruleSug = getSuggestionsFor(task);
        renderDrawerSuggestions(task, ruleSug, "rule");
    }

    // Footer 操作
    $("#drawerFooter").innerHTML = `
        <button class="btn-ghost" data-action="drawer-edit">编辑</button>
        <button class="btn-primary" data-action="drawer-toggle">${task.done ? "标记未完成" : "标记完成"}</button>
    `;
}

// 显示 AI 加载占位
function renderDrawerLoading(task) {
    const siblings = drawerState.siblingsHtml || "";
    $("#drawerBody").innerHTML = `
        <div class="ds-source-bar">
            <span class="ds-source ds-source-ai">⚡ AI 正在生成专属建议...</span>
        </div>
        ${siblings}
        <div class="ds-loading">
            <div class="ds-skel ds-skel-h"></div>
            <div class="ds-skel ds-skel-l"></div>
            <div class="ds-skel ds-skel-l"></div>
            <div class="ds-skel ds-skel-h" style="margin-top:24px;"></div>
            <div class="ds-skel ds-skel-l"></div>
            <div class="ds-skel ds-skel-l"></div>
            <div class="ds-skel ds-skel-h" style="margin-top:24px;"></div>
            <div class="ds-skel ds-skel-l"></div>
        </div>
    `;
}

// AI 失败且禁用回退时
function renderDrawerError(task) {
    const siblings = drawerState.siblingsHtml || "";
    $("#drawerBody").innerHTML = `
        <div class="ds-source-bar">
            <span class="ds-source ds-source-fail">⚠ AI 生成失败</span>
            <button class="ds-regen" data-action="regen-suggest" title="重新生成">↻ 重新生成</button>
        </div>
        ${siblings}
        <div class="ds-error">
            <p>AI 服务暂时不可用,请稍后重试,或在设置中开启「AI 失败时回退到规则版」。</p>
        </div>
    `;
}

/**
 * 渲染建议内容到 drawerBody
 * @param {string} source "ai" | "rule" | "rule-fallback"
 */
function renderDrawerSuggestions(task, sug, source) {
    const read = task.suggestionsRead || {};
    const sections = [
        { key: "ideas", icon: "💡", title: "思路建议" },
        { key: "efficiency", icon: "⚡", title: "效率技巧" },
        { key: "pitfalls", icon: "⚠️", title: "容易踩的坑" },
        { key: "done", icon: "✅", title: "完成标准" },
    ];

    let sourceBadge = "";
    let regenBtn = "";
    if (source === "ai") {
        sourceBadge = '<span class="ds-source ds-source-ai" title="由 AI 针对此任务生成">⚡ AI 专属建议</span>';
        regenBtn = '<button class="ds-regen" data-action="regen-suggest" title="重新生成">↻ 换一组</button>';
    } else if (source === "rule-fallback") {
        sourceBadge = '<span class="ds-source ds-source-fallback" title="AI 调用失败,已回退到本地规则">⚠ AI 失败,已用通用建议</span>';
        regenBtn = '<button class="ds-regen" data-action="regen-suggest" title="重新生成">↻ 重试 AI</button>';
    } else {
        sourceBadge = '<span class="ds-source ds-source-rule" title="本地规则。在设置中启用 AI 可获得专属建议">📖 通用建议</span>';
    }

    const body = sections
        .map((sec) => {
            if (!sug[sec.key] || sug[sec.key].length === 0) return "";
            const items = sug[sec.key]
                .map((it) => {
                    const isRead = !!read[it.id];
                    return `
                        <li class="ds-item ${isRead ? "checked" : ""}" data-sid="${it.id}">
                            <button class="ds-check" data-action="suggest-toggle" data-sid="${it.id}" aria-label="标记"></button>
                            <span class="ds-text">${escapeHTML(it.text)}</span>
                        </li>
                    `;
                })
                .join("");
            return `
                <section class="ds-section">
                    <h4><span class="ds-icon">${sec.icon}</span>${sec.title}</h4>
                    <ul class="ds-list">${items}</ul>
                </section>
            `;
        })
        .join("");

    const siblings = drawerState.siblingsHtml || "";
    $("#drawerBody").innerHTML = `<div class="ds-source-bar">${sourceBadge}${regenBtn}</div>` + siblings + body;
}

function closeModal(id) {
    const modal = $("#" + id);
    if (!modal || !modal.classList.contains("show")) return;
    modal.classList.add("closing");
    setTimeout(() => {
        modal.classList.remove("show");
        modal.classList.remove("closing");
    }, 160);
}

// ============ 提示 ============
/**
 * Toast 升级版:支持类型、堆叠、进度条、撤销
 *
 * 用法:
 *   toast("已保存")               // info
 *   toast("已删除", "success")
 *   toast("失败", "error")
 *   toast("已删除 3 项", "success", { undo: () => restore() })
 *   toast("注意检查", "warning", { duration: 5000 })
 */
const TOAST_ICONS = {
    success: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>',
    error:   '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="15" y1="9" x2="9" y2="15"/><line x1="9" y1="9" x2="15" y2="15"/></svg>',
    warning: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>',
    info:    '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/></svg>',
};

let toastIdCounter = 0;
function toast(msg, type = "info", opts = {}) {
    // 兼容旧调用: toast("xxx") 默认 info
    if (!["success", "error", "warning", "info"].includes(type)) type = "info";

    const duration = opts.duration ?? (type === "error" ? 4000 : 2500);
    const id = `toast-${++toastIdCounter}`;
    const hasUndo = typeof opts.undo === "function";

    // 容器: 多个 toast 堆叠
    let container = document.getElementById("toastContainer");
    if (!container) {
        container = document.createElement("div");
        container.id = "toastContainer";
        container.className = "toast-container";
        document.body.appendChild(container);
    }

    // 单个 toast 元素
    const el = document.createElement("div");
    el.className = `toast-item toast-${type}`;
    el.id = id;
    el.innerHTML = `
        <span class="toast-icon">${TOAST_ICONS[type]}</span>
        <span class="toast-msg"></span>
        ${hasUndo ? '<button class="toast-undo">撤销</button>' : ""}
        <button class="toast-close" aria-label="关闭">×</button>
        <div class="toast-progress"><div class="toast-progress-fill"></div></div>
    `;
    el.querySelector(".toast-msg").textContent = msg;
    container.appendChild(el);

    // 触发进入动画
    requestAnimationFrame(() => el.classList.add("show"));

    // 进度条动画(从 100% 到 0%)
    const progFill = el.querySelector(".toast-progress-fill");
    progFill.style.transition = `width ${duration}ms linear`;
    requestAnimationFrame(() => {
        progFill.style.width = "0%";
    });

    // 关闭函数
    let closed = false;
    let timer = null;
    const close = () => {
        if (closed) return;
        closed = true;
        if (timer) clearTimeout(timer);
        el.classList.remove("show");
        el.classList.add("hiding");
        setTimeout(() => el.remove(), 220);
    };

    // 自动关闭
    timer = setTimeout(close, duration);

    // 鼠标悬停: 暂停计时
    el.addEventListener("mouseenter", () => {
        if (timer) clearTimeout(timer);
        progFill.style.transition = "none";
    });
    el.addEventListener("mouseleave", () => {
        if (closed) return;
        // 重置进度从当前剩余宽度继续
        const computedWidth = parseFloat(getComputedStyle(progFill).width);
        const totalWidth = parseFloat(getComputedStyle(el.querySelector(".toast-progress")).width);
        const remainPct = Math.max(0, computedWidth / totalWidth);
        const remainTime = Math.max(500, duration * remainPct);
        progFill.style.transition = `width ${remainTime}ms linear`;
        requestAnimationFrame(() => { progFill.style.width = "0%"; });
        timer = setTimeout(close, remainTime);
    });

    // 关闭按钮
    el.querySelector(".toast-close").addEventListener("click", close);

    // 撤销按钮
    if (hasUndo) {
        el.querySelector(".toast-undo").addEventListener("click", () => {
            try { opts.undo(); } catch {}
            close();
        });
    }

    return { close, id };
}

// ============ 事件绑定 ============
function bindEvents() {
    // 导航
    $$(".nav-item").forEach((btn) => {
        btn.addEventListener("click", () => switchView(btn.dataset.view));
    });

    // 快速添加
    $("#quickAddBtn").addEventListener("click", quickAdd);
    $("#quickAddInput").addEventListener("keydown", (e) => {
        if (e.key === "Enter") quickAdd();
    });

    // 任务列表事件委托：勾选 / 编辑 / 删除
    document.body.addEventListener("click", (e) => {
        const action = e.target.closest("[data-action]");
        if (!action) {
            // 没点中具体操作按钮 → 检查是否点在任务卡片上
            const card = e.target.closest(".task-item, .timeline-row[data-id]");
            if (card && card.dataset.id) {
                if (e.target.closest("button")) return;
                // 选择模式下: 点卡片切换选择状态
                if (state.selectMode) {
                    toggleTaskSelect(card.dataset.id);
                    return;
                }
                openTaskDrawer(card.dataset.id);
            }
            return;
        }
        const item = action.closest("[data-id]");
        const id = item ? item.dataset.id : null;
        const type = action.dataset.action;

        if (type === "toggle" && id) {
            toggleTask(id);
            const t = state.tasks.find((x) => x.id === id);
            if (t && t.done) toast("已完成", "success");
            render();
        } else if (type === "edit" && id) {
            openTaskModal(id);
        } else if (type === "delete" && id) {
            if (confirm("确定删除这个任务？")) {
                animateRemoveTask(id);
            }
        } else if (type === "delete-project" && id) {
            e.stopPropagation();
            if (confirm("删除项目后，相关任务会保留但解除归属。确定继续？")) {
                deleteProject(id);
                render();
            }
        } else if (type === "select" && id) {
            e.stopPropagation();
            toggleTaskSelect(id);
        }
    });

    // 切换单个任务的选择状态
    function toggleTaskSelect(id) {
        if (state.selectedIds.has(id)) state.selectedIds.delete(id);
        else state.selectedIds.add(id);
        renderAll();
    }

    // 周视图：点击日期空白处添加
    document.body.addEventListener("click", (e) => {
        const addBtn = e.target.closest(".day-add");
        if (addBtn) {
            openTaskModal(null, { date: addBtn.dataset.date });
        }
    });

    // 周视图前后切换
    $("#weekPrev").addEventListener("click", () => {
        state.weekOffset--;
        renderWeek();
    });
    $("#weekNext").addEventListener("click", () => {
        state.weekOffset++;
        renderWeek();
    });

    // 弹窗关闭
    $$("[data-close]").forEach((b) => {
        b.addEventListener("click", () => closeModal(b.dataset.close));
    });
    $$(".modal").forEach((m) => {
        m.addEventListener("click", (e) => {
            if (e.target === m) closeModal(m.id);
        });
    });
    document.addEventListener("keydown", (e) => {
        if (e.key === "Escape") {
            // 抽屉优先关
            if ($("#taskDrawer").classList.contains("open")) {
                closeTaskDrawer();
                return;
            }
            $$(".modal.show").forEach((m) => closeModal(m.id));
        }
    });

    // 任务表单
    $("#taskForm").addEventListener("submit", (e) => {
        e.preventDefault();
        const id = $("#taskId").value;
        const data = {
            title: $("#taskTitle").value,
            desc: $("#taskDesc").value,
            date: $("#taskDate").value || todayStr(),
            period: $("#taskPeriod").value,
            priority: $("#taskPriority").value,
            duration: $("#taskDuration").value,
            projectId: $("#taskProject").value,
        };
        if (!data.title.trim()) return;
        if (id) {
            updateTask(id, data);
            toast("已更新");
        } else {
            addTask(data);
            toast("已添加");
        }
        closeModal("taskModal");
        render();
    });

    // 项目表单
    $("#projectForm").addEventListener("submit", (e) => {
        e.preventDefault();
        const name = $("#projectName").value.trim();
        if (!name) return;
        addProject(name, state.selectedColor);
        closeModal("projectModal");
        toast("项目已创建");
        render();
    });

    // 颜色选择
    $$("#colorPicker span").forEach((s) => {
        s.addEventListener("click", () => {
            state.selectedColor = s.dataset.color;
            $$("#colorPicker span").forEach((x) =>
                x.classList.toggle("selected", x === s)
            );
        });
    });

    // 打开弹窗
    $("#openAddModal").addEventListener("click", () => openTaskModal());
    $("#openProjectModal").addEventListener("click", () => openProjectModal());

    // 智能排程
    $("#autoScheduleBtn").addEventListener("click", () => {
        openPlanModal();
    });

    // 智能排程对话框：实时预览
    $("#planInput").addEventListener("input", () => {
        clearTimeout(planPreviewTimer);
        // 启用 AI 时延迟久一点(避免边输入边发请求烧钱),否则快速反馈
        const delay = aiAvailable() ? 1500 : 250;
        planPreviewTimer = setTimeout(updatePlanPreview, delay);
    });

    // 智能排程对话框：执行解析+排程
    $("#planRunBtn").addEventListener("click", async () => {
        const input = $("#planInput").value.trim();
        const merge = $("#planMergeChk").checked;
        const ok = await runPlanAndSchedule({ input, merge });
        if (ok) closeModal("planModal");
    });

    // 智能排程对话框：仅排程已有
    $("#planScheduleOnlyBtn").addEventListener("click", async () => {
        const ok = await runPlanAndSchedule({ input: "", merge: true });
        if (ok) closeModal("planModal");
    });

    // 任务建议抽屉：关闭按钮 / 遮罩
    $("#drawerCloseBtn").addEventListener("click", closeTaskDrawer);
    $("#drawerOverlay").addEventListener("click", closeTaskDrawer);

    // 抽屉内的事件委托：勾选建议 / 同根跳转 / 编辑 / 完成
    $("#taskDrawer").addEventListener("click", (e) => {
        // 同根任务跳转
        const sib = e.target.closest("[data-sib-id]");
        if (sib) {
            const id = sib.dataset.sibId;
            drawerState.taskId = null; // 强制重新打开
            openTaskDrawer(id);
            return;
        }

        const action = e.target.closest("[data-action]");
        if (!action) return;
        const type = action.dataset.action;
        const taskId = drawerState.taskId;
        if (!taskId) return;
        const task = state.tasks.find((t) => t.id === taskId);
        if (!task) return;

        if (type === "suggest-toggle") {
            const sid = action.dataset.sid;
            if (!task.suggestionsRead) task.suggestionsRead = {};
            task.suggestionsRead[sid] = !task.suggestionsRead[sid];
            save();
            renderTaskDrawer();
        } else if (type === "drawer-edit") {
            closeTaskDrawer();
            openTaskModal(taskId);
        } else if (type === "drawer-toggle") {
            toggleTask(taskId);
            render();
            renderTaskDrawer();
        } else if (type === "regen-suggest") {
            // 重新生成 AI 建议(忽略缓存)
            if (!aiAvailable()) {
                toast("先在设置里启用 AI", "warning");
                return;
            }
            renderDrawerLoading(task);
            const taskIdSnap = task.id;
            aiSuggestionsFor(task, { bypassCache: true }).then((aiSug) => {
                if (drawerState.taskId !== taskIdSnap) return;
                if (aiSug) {
                    renderDrawerSuggestions(task, aiSug, "ai");
                    toast("已重新生成", "success");
                } else if (aiState.fallback !== false) {
                    const ruleSug = getSuggestionsFor(task);
                    renderDrawerSuggestions(task, ruleSug, "rule-fallback");
                    toast("AI 调用失败,已用通用建议", "warning");
                } else {
                    renderDrawerError(task);
                }
            });
        }
    });

    // 生成日报
    $("#reportBtn").addEventListener("click", () => {
        openReportModal(todayStr());
    });

    // 日报：日期变更 → 重新加载该日任务
    $("#reportDate").addEventListener("change", (e) => {
        reportState.date = e.target.value || todayStr();
        renderReportSummaryBar();
        renderReportPreview();
    });

    // 日报：作者输入 → 更新预览
    $("#reportAuthor").addEventListener("input", (e) => {
        reportState.author = e.target.value;
        renderReportPreview();
    });

    // 日报：格式切换
    $$(".report-format-tab").forEach((b) => {
        b.addEventListener("click", () => {
            reportState.format = b.dataset.format;
            $$(".report-format-tab").forEach((x) =>
                x.classList.toggle("active", x === b)
            );
            renderReportPreview();
        });
    });

    // 日报：重新生成（再跑一遍）
    $("#regenerateReportBtn").addEventListener("click", () => {
        renderReportSummaryBar();
        renderReportPreview();
        toast("已重新生成");
    });

    // 日报：复制 / 下载
    $("#copyReportBtn").addEventListener("click", copyReport);
    $("#downloadReportBtn").addEventListener("click", downloadReport);

    // 今日 Tab 切换
    $$(".today-tab").forEach((btn) => {
        btn.addEventListener("click", () => switchTodayTab(btn.dataset.tab));
    });

    // 筛选
    ["searchInput", "filterStatus", "filterPriority", "filterProject"].forEach((id) => {
        $("#" + id).addEventListener("input", renderAll);
        $("#" + id).addEventListener("change", renderAll);
    });

    // 批量选择: 进入/退出
    $("#toggleSelectModeBtn")?.addEventListener("click", () => toggleSelectMode(true));
    $("#exitSelectBtn")?.addEventListener("click", () => toggleSelectMode(false));

    // 批量选择: 全选 / 取消全选
    $("#bulkSelectAll")?.addEventListener("change", (e) => {
        const checked = e.target.checked;
        // 当前可见的任务
        const visibleItems = document.querySelectorAll("#allTaskList .task-item[data-id]");
        const visibleIds = [...visibleItems].map((el) => el.dataset.id);
        if (checked) {
            visibleIds.forEach((id) => state.selectedIds.add(id));
        } else {
            visibleIds.forEach((id) => state.selectedIds.delete(id));
        }
        renderAll();
    });

    // 批量删除
    $("#bulkDeleteBtn")?.addEventListener("click", () => {
        const ids = [...state.selectedIds];
        if (ids.length === 0) return;
        if (!confirm(`确定删除 ${ids.length} 个任务?此操作不可撤销。`)) return;
        ids.forEach((id) => deleteTask(id));
        state.selectedIds.clear();
        toast(`已删除 ${ids.length} 个任务`, "success");
        render();
    });

    // 批量标记完成
    $("#bulkDoneBtn")?.addEventListener("click", () => {
        const ids = [...state.selectedIds];
        if (ids.length === 0) return;
        ids.forEach((id) => {
            const t = state.tasks.find((x) => x.id === id);
            if (t && !t.done) {
                t.done = true;
                t.completedAt = new Date().toISOString();
            }
        });
        save();
        toast(`已完成 ${ids.length} 个任务`, "success");
        render();
    });

    // 批量标记未完成
    $("#bulkUndoneBtn")?.addEventListener("click", () => {
        const ids = [...state.selectedIds];
        if (ids.length === 0) return;
        ids.forEach((id) => {
            const t = state.tasks.find((x) => x.id === id);
            if (t && t.done) {
                t.done = false;
                t.completedAt = null;
            }
        });
        save();
        toast(`已恢复 ${ids.length} 个任务`, "info");
        render();
    });
}

function switchTodayTab(name) {
    $$(".today-tab").forEach((b) => b.classList.toggle("active", b.dataset.tab === name));
    $$(".today-pane").forEach((p) => p.classList.toggle("active", p.id === `pane-${name}`));
}

// ============ 快速添加 ============
function quickAdd() {
    const input = $("#quickAddInput");
    const title = input.value.trim();
    if (!title) {
        input.focus();
        return;
    }
    addTask({
        title,
        priority: $("#quickAddPriority").value,
        duration: $("#quickAddDuration").value || 30,
        date: todayStr(),
        period: "unscheduled",
    });
    input.value = "";
    $("#quickAddDuration").value = "";
    toast("已添加");
    render();
}

// ============ 首次加载演示数据 ============
function seedIfEmpty() {
    if (state.tasks.length === 0 && state.projects.length === 0) {
        const proj = addProject("个人成长", "#5b8def");
        const today = todayStr();
        addTask({
            title: "梳理本周工作重点",
            desc: "列出 3 件最重要的事，分配到每天",
            date: today,
            period: "morning",
            priority: "high",
            duration: 30,
            projectId: proj.id,
        });
        addTask({
            title: "回复待处理邮件",
            date: today,
            period: "morning",
            priority: "medium",
            duration: 20,
        });
        addTask({
            title: "运动 30 分钟",
            date: today,
            period: "evening",
            priority: "low",
            duration: 30,
            projectId: proj.id,
        });
    }
}

// ============ 日报生成 ============
const reportState = {
    format: "md",       // "md" | "text"
    date: null,         // 当前正在编辑的日报日期
    author: "",
};

/**
 * 打开日报弹窗：直接生成完整报告
 */
function openReportModal(dateStr) {
    const date = dateStr || todayStr();
    reportState.date = date;
    reportState.format = "md";

    $("#reportDate").value = date;
    $("#reportAuthor").value = reportState.author || "";

    // 切到 markdown 标签
    $$(".report-format-tab").forEach((b) =>
        b.classList.toggle("active", b.dataset.format === "md")
    );

    renderReportSummaryBar();
    renderReportPreview();

    $("#reportModal").classList.add("show");
}

/**
 * 渲染顶部概要条
 */
function renderReportSummaryBar() {
    const date = reportState.date;
    const dayTasks = state.tasks.filter((t) => t.date === date);
    const done = dayTasks.filter((t) => t.done);
    const total = dayTasks.length;
    const rate = total === 0 ? 0 : Math.round((done.length / total) * 100);
    const doneDuration = done.reduce((s, t) => s + (t.duration || 0), 0);

    let levelText = "无任务记录";
    if (total > 0) {
        if (rate === 100) levelText = "全部完成";
        else if (rate >= 80) levelText = "推进顺利";
        else if (rate >= 50) levelText = "稳步推进";
        else if (rate > 0) levelText = "部分推进";
        else levelText = "需要复盘";
    }

    $("#reportSummaryBar").innerHTML = `
        <div class="item">状态 <strong>${levelText}</strong></div>
        <div class="item">任务 <strong>${done.length}/${total}</strong></div>
        <div class="item">完成率 <strong>${rate}%</strong></div>
        ${doneDuration > 0 ? `<div class="item">投入 <strong>${durationToHuman(doneDuration)}</strong></div>` : ""}
    `;
}

/**
 * 生成日报内容
 */
function generateReport(format) {
    const date = reportState.date;
    const author = $("#reportAuthor").value.trim();
    reportState.author = author; // 记住作者

    const dayTasks = state.tasks.filter((t) => t.date === date);
    const done = dayTasks
        .filter((t) => t.done)
        .sort((a, b) => (a.startMin ?? 9999) - (b.startMin ?? 9999));
    const pending = dayTasks
        .filter((t) => !t.done)
        .sort((a, b) => {
            const order = { high: 0, medium: 1, low: 2 };
            return order[a.priority] - order[b.priority];
        });

    // 标题
    const d = parseDate(date);
    const week = ["日", "一", "二", "三", "四", "五", "六"][d.getDay()];
    const dateLabel = `${d.getFullYear()} 年 ${d.getMonth() + 1} 月 ${d.getDate()} 日 周${week}`;
    const titleText = `${dateLabel} 工作日报${author ? ` · ${author}` : ""}`;

    // 统计
    const totalDuration = dayTasks.reduce((s, t) => s + (t.duration || 0), 0);
    const doneDuration = done.reduce((s, t) => s + (t.duration || 0), 0);
    const completionRate =
        dayTasks.length === 0 ? 0 : Math.round((done.length / dayTasks.length) * 100);

    // 分组：按项目统计完成情况
    const byProject = {};
    for (const t of dayTasks) {
        const key = t.projectId || "_none";
        if (!byProject[key]) byProject[key] = { name: "其他", done: 0, total: 0 };
        const proj = findProject(t.projectId);
        if (proj) byProject[key].name = proj.name;
        byProject[key].total++;
        if (t.done) byProject[key].done++;
    }

    if (format === "md") {
        return buildMarkdown({
            title: titleText,
            dateLabel,
            author,
            done,
            pending,
            stats: {
                total: dayTasks.length,
                doneCount: done.length,
                pendingCount: pending.length,
                completionRate,
                totalDuration,
                doneDuration,
            },
            byProject,
        });
    } else {
        return buildPlainText({
            title: titleText,
            dateLabel,
            author,
            done,
            pending,
            stats: {
                total: dayTasks.length,
                doneCount: done.length,
                pendingCount: pending.length,
                completionRate,
                totalDuration,
                doneDuration,
            },
            byProject,
        });
    }
}

function durationToHuman(min) {
    if (min < 60) return `${min} 分钟`;
    const h = Math.floor(min / 60);
    const m = min % 60;
    return m === 0 ? `${h} 小时` : `${h} 小时 ${m} 分钟`;
}

/**
 * Markdown 格式
 */
function buildMarkdown({ title, dateLabel, author, done, pending, stats, byProject }) {
    const lines = [];
    lines.push(`# ${title}`);
    lines.push("");
    lines.push(`> 📅 ${dateLabel}${author ? ` &nbsp;|&nbsp; 👤 ${author}` : ""}`);
    lines.push("");

    // 概览
    lines.push("## 📊 今日概览");
    lines.push("");
    lines.push(`- 任务总数：**${stats.total}** 项（已完成 ${stats.doneCount}，未完成 ${stats.pendingCount}）`);
    lines.push(`- 完成率：**${stats.completionRate}%**`);
    if (stats.totalDuration > 0) {
        lines.push(
            `- 投入时长：**${durationToHuman(stats.doneDuration)}** / 计划 ${durationToHuman(stats.totalDuration)}`
        );
    }
    if (Object.keys(byProject).length > 1 || (Object.keys(byProject).length === 1 && !byProject._none)) {
        const items = Object.values(byProject).map(
            (p) => `${p.name}（${p.done}/${p.total}）`
        );
        lines.push(`- 项目分布：${items.join("、")}`);
    }
    lines.push("");

    // 已完成
    lines.push("## ✅ 已完成工作");
    lines.push("");
    if (done.length === 0) {
        lines.push("_今日暂无已完成事项。_");
    } else {
        done.forEach((t, i) => {
            const proj = findProject(t.projectId);
            const projTag = proj ? ` \`${proj.name}\`` : "";
            const timeRange =
                t.startMin != null && t.endMin != null
                    ? `${minToHM(t.startMin)}-${minToHM(t.endMin)}`
                    : durationToHuman(t.duration || 30);
            lines.push(`${i + 1}. **${t.title}**${projTag}`);
            lines.push(`   - 用时：${timeRange}（${priorityLabel(t.priority)}优先级）`);
            lines.push(`   - 成效：${defaultDoneEffect(t)}`);
        });
    }
    lines.push("");

    // 未完成
    lines.push("## ⏳ 未完成工作");
    lines.push("");
    if (pending.length === 0) {
        lines.push("_今日所有计划任务均已完成 🎉_");
    } else {
        pending.forEach((t, i) => {
            const proj = findProject(t.projectId);
            const projTag = proj ? ` \`${proj.name}\`` : "";
            lines.push(`${i + 1}. **${t.title}**${projTag}`);
            lines.push(`   - 计划：${durationToHuman(t.duration || 30)}（${priorityLabel(t.priority)}优先级）`);
            lines.push(`   - 原因与进展：${defaultPendingReason(t)}`);
        });
    }
    lines.push("");

    // 总结（自动生成）
    const summary = autoSummary(done, pending, stats);
    const tomorrow = autoTomorrow(pending);
    lines.push("## 💭 总结与计划");
    lines.push("");
    lines.push("**今日总结**");
    lines.push("");
    lines.push(summary);
    lines.push("");
    lines.push("**明日重点**");
    lines.push("");
    lines.push(tomorrow);
    lines.push("");

    lines.push("---");
    lines.push(`*由「工作计划」自动生成 · ${new Date().toLocaleString("zh-CN")}*`);

    return lines.join("\n");
}

/**
 * 纯文本格式
 */
function buildPlainText({ title, dateLabel, author, done, pending, stats, byProject }) {
    const lines = [];
    lines.push(title);
    lines.push("=".repeat(Math.min(title.length * 2, 60)));
    lines.push("");
    lines.push(`日期：${dateLabel}`);
    if (author) lines.push(`报告人：${author}`);
    lines.push("");

    lines.push("【今日概览】");
    lines.push(`  任务总数：${stats.total} 项（已完成 ${stats.doneCount}，未完成 ${stats.pendingCount}）`);
    lines.push(`  完成率：${stats.completionRate}%`);
    if (stats.totalDuration > 0) {
        lines.push(`  投入时长：${durationToHuman(stats.doneDuration)} / 计划 ${durationToHuman(stats.totalDuration)}`);
    }
    lines.push("");

    lines.push("【已完成工作】");
    if (done.length === 0) {
        lines.push("  （无）");
    } else {
        done.forEach((t, i) => {
            const proj = findProject(t.projectId);
            const projTag = proj ? `[${proj.name}] ` : "";
            const timeRange =
                t.startMin != null && t.endMin != null
                    ? `${minToHM(t.startMin)}-${minToHM(t.endMin)}`
                    : durationToHuman(t.duration || 30);
            lines.push(`  ${i + 1}. ${projTag}${t.title}`);
            lines.push(`     用时：${timeRange} | 优先级：${priorityLabel(t.priority)}`);
            lines.push(`     成效：${defaultDoneEffect(t)}`);
        });
    }
    lines.push("");

    lines.push("【未完成工作】");
    if (pending.length === 0) {
        lines.push("  （无）");
    } else {
        pending.forEach((t, i) => {
            const proj = findProject(t.projectId);
            const projTag = proj ? `[${proj.name}] ` : "";
            lines.push(`  ${i + 1}. ${projTag}${t.title}`);
            lines.push(`     计划：${durationToHuman(t.duration || 30)} | 优先级：${priorityLabel(t.priority)}`);
            lines.push(`     原因与进展：${defaultPendingReason(t)}`);
        });
    }
    lines.push("");

    const summary = autoSummary(done, pending, stats);
    const tomorrow = autoTomorrow(pending);
    lines.push("【今日总结】");
    summary.split(/\n+/).forEach((line) => lines.push(`  ${line}`));
    lines.push("");
    lines.push("【明日重点】");
    tomorrow.split(/\n+/).forEach((line) => lines.push(`  ${line}`));
    lines.push("");

    lines.push("---");
    lines.push(`由「工作计划」自动生成 · ${new Date().toLocaleString("zh-CN")}`);

    return lines.join("\n");
}

/**
 * 智能识别任务类型（基于标题关键词）
 */
function detectTaskKind(title) {
    const t = title || "";
    const rules = [
        { kind: "meeting",  verb: "参加", complete: "参与并形成会议结论", progress: "会议尚未召开/议程协调中", keys: ["会议", "评审", "对齐", "周会", "晨会", "复盘会", "例会", "讨论会", "答辩"] },
        { kind: "comm",     verb: "对接", complete: "完成沟通对接，达成一致", progress: "沟通仍在进行/对方未回复", keys: ["沟通", "对接", "协调", "确认", "对齐", "讨论", "联系", "回复", "答疑"] },
        { kind: "email",    verb: "处理", complete: "完成邮件处理与回复", progress: "邮件仍在排队/部分待回复", keys: ["邮件", "邮箱", "回信"] },
        { kind: "review",   verb: "评审", complete: "完成评审并提出反馈意见", progress: "评审材料阅读中/结论未出", keys: ["评审", "审核", "审阅", "code review", "review", "走查", "检查", "校对"] },
        { kind: "design",   verb: "设计", complete: "完成方案设计，输出可执行的设计稿", progress: "方案在持续打磨/部分模块待定", keys: ["设计", "方案", "架构", "原型", "ui", "建模", "选型"] },
        { kind: "code",     verb: "开发", complete: "完成功能开发并通过自测", progress: "代码已开始编写/部分逻辑待完善", keys: ["开发", "编码", "实现", "重构", "代码", "功能", "接口", "api", "联调", "调通", "联调", "迁移", "集成"] },
        { kind: "fix",      verb: "修复", complete: "定位并修复问题，验证通过", progress: "正在排查/暂未复现", keys: ["修复", "fix", "bug", "缺陷", "问题排查", "故障", "异常", "报错", "调试"] },
        { kind: "test",     verb: "测试", complete: "完成测试用例执行，结果符合预期", progress: "测试用例编写中/部分场景待覆盖", keys: ["测试", "test", "用例", "回归", "压测", "qa", "验证"] },
        { kind: "deploy",   verb: "发布", complete: "完成发布上线，运行稳定", progress: "发布流程进行中/灰度观察阶段", keys: ["发布", "上线", "部署", "deploy", "release", "投产", "灰度"] },
        { kind: "doc",      verb: "撰写", complete: "完成文档撰写并归档", progress: "文档大纲已成形/正文撰写中", keys: ["文档", "doc", "说明", "手册", "wiki", "记录", "纪要", "整理", "归档", "知识库"] },
        { kind: "report",   verb: "完成", complete: "完成报告输出，已提交相关方", progress: "报告框架已搭好/数据补充中", keys: ["报告", "汇报", "周报", "月报", "总结", "述职", "ppt", "幻灯片"] },
        { kind: "research", verb: "调研", complete: "完成调研，形成结论与建议", progress: "信息收集进行中/部分结论待验证", keys: ["调研", "研究", "学习", "了解", "查阅", "查询", "阅读", "看", "探索", "spike"] },
        { kind: "plan",     verb: "规划", complete: "完成规划与拆解，明确下一步", progress: "思路梳理中/部分细节待打磨", keys: ["规划", "计划", "梳理", "拆解", "盘点", "整理", "排期"] },
        { kind: "data",     verb: "处理", complete: "完成数据处理与核对，结果可用", progress: "数据采集/清洗中", keys: ["数据", "报表", "表格", "统计", "分析", "数据集", "录入", "导出"] },
        { kind: "exercise", verb: "完成", complete: "完成训练，状态良好", progress: "尚未开始/受时间影响推迟", keys: ["运动", "锻炼", "跑步", "健身", "训练", "瑜伽"] },
        { kind: "learn",    verb: "学习", complete: "完成学习，掌握要点", progress: "正在学习中/部分章节待消化", keys: ["学习", "练习", "刷题", "课程", "网课", "看书", "阅读"] },
    ];
    for (const r of rules) {
        for (const k of r.keys) {
            if (t.toLowerCase().includes(k.toLowerCase())) return r;
        }
    }
    return {
        kind: "general",
        verb: "推进",
        complete: "按计划完成，达到预期效果",
        progress: "尚未启动或正在推进中",
    };
}

/**
 * 自动生成已完成任务的成效描述
 */
function defaultDoneEffect(t) {
    const kind = detectTaskKind(t.title);
    const proj = findProject(t.projectId);

    // 基础成效语
    const base = kind.complete;

    // 根据优先级和时长，附加修饰
    const isLong = (t.duration || 0) >= 60;
    const isHigh = t.priority === "high";

    const extras = [];
    if (isHigh && isLong) {
        extras.push("作为今日重点投入较多时间");
    } else if (isHigh) {
        extras.push("优先完成的重点项");
    } else if (isLong) {
        extras.push(`累计投入 ${durationToHuman(t.duration)}`);
    }

    // 时间窗口（如果有排程）
    let timeHint = "";
    if (t.startMin != null && t.endMin != null) {
        timeHint = `于 ${minToHM(t.startMin)}-${minToHM(t.endMin)} 完成，`;
    }

    // 项目归属
    const projHint = proj ? `属于「${proj.name}」` : "";

    // 组装
    const parts = [];
    if (timeHint) parts.push(timeHint.replace(/，$/, ""));
    parts.push(base);
    if (projHint) parts.push(projHint);
    if (extras.length) parts.push(extras.join("，"));

    return parts.join("，") + "。";
}

/**
 * 自动判断未完成原因
 *
 * 综合判断：
 * - 排程内但未完成 → 时间投入不足/被打断
 * - 排在 17 点前但当前时间未到 → 仍按计划进行中
 * - 未排入 / 排在工作时间外（溢出）→ 当日精力或时间无法承载
 * - 低优先级未完成 → 让位给更紧急事项
 * - 高优先级未完成 → 标记为遇到阻塞
 */
function defaultPendingReason(t) {
    const kind = detectTaskKind(t.title);
    const proj = findProject(t.projectId);
    const projHint = proj ? `「${proj.name}」` : "";

    const now = new Date();
    const nowMin = now.getHours() * 60 + now.getMinutes();
    const isToday = t.date === todayStr();

    // 1. 没有排程时间，且 scheduled 为 false → 溢出或未排程
    if (t.startMin == null) {
        if (t.scheduled === false && t.endMin == null) {
            // 之前尝试排程过但溢出
            return `当日工作时间未能容纳，${projHint}该项让位于其他更紧急事项；进展：${kind.progress}，已纳入后续计划继续推进。`;
        }
        // 从未排程
        if (t.priority === "low") {
            return `${projHint}属于次要事项，今日未能腾出时间，${kind.progress}；计划在后续低负载时段处理。`;
        }
        return `今日尚未排入具体时段，${kind.progress}；将在明日重新评估优先级后推进。`;
    }

    // 2. 排程在工作时间内
    // 2a. 当天且时段未到 → 进行中或待启动
    if (isToday && nowMin < t.startMin) {
        return `按计划安排在 ${minToHM(t.startMin)} 启动，${kind.progress}；将按既定时间推进。`;
    }
    // 2b. 当天且时段进行中 → 仍在进行
    if (isToday && nowMin >= t.startMin && nowMin < t.endMin) {
        return `当前正按计划推进中（${minToHM(t.startMin)}-${minToHM(t.endMin)}），${kind.progress}；预计于结束时段达到完成状态。`;
    }
    // 2c. 当天且时段已过未完成 → 实际投入不足
    if (isToday && nowMin >= t.endMin) {
        if (t.priority === "high") {
            return `原定 ${minToHM(t.startMin)}-${minToHM(t.endMin)} 完成，但${projHint}遇到的问题超出预估，${kind.progress}；明日优先续作并视情况追加投入。`;
        }
        if (t.priority === "low") {
            return `原定时段被更高优先级事项占用，${kind.progress}；属于次要事项，将在合适时段继续。`;
        }
        return `计划时段（${minToHM(t.startMin)}-${minToHM(t.endMin)}）实际投入不足以收尾，${kind.progress}；明日继续完成剩余部分。`;
    }
    // 2d. 非当天（往日的未完成） → 累积进展中
    return `${kind.progress}；该项跨日推进，将持续投入直至完成。`;
}

/**
 * 自动生成今日总结
 */
function autoSummary(done, pending, stats) {
    const rate = stats.completionRate;
    const lines = [];

    // 完成率定调
    if (stats.total === 0) {
        return "今日没有正式列入计划的任务，可借此机会回顾近期进展或补充规划。";
    }
    if (rate === 100) {
        lines.push(`今日全部 ${stats.total} 项任务均已完成，节奏紧凑、产出稳定。`);
    } else if (rate >= 80) {
        lines.push(`今日完成 ${stats.doneCount}/${stats.total} 项（${rate}%），整体推进顺利。`);
    } else if (rate >= 50) {
        lines.push(`今日完成 ${stats.doneCount}/${stats.total} 项（${rate}%），主要事项基本推进，个别任务延后。`);
    } else if (rate > 0) {
        lines.push(`今日完成 ${stats.doneCount}/${stats.total} 项（${rate}%），部分任务受阻，需在明日重新分配时间与精力。`);
    } else {
        lines.push(`今日 ${stats.total} 项任务均未达完成状态，需要复盘是否在排期、优先级或外部依赖上存在问题。`);
    }

    // 高优先级完成情况
    const highTotal = [...done, ...pending].filter((t) => t.priority === "high").length;
    const highDone = done.filter((t) => t.priority === "high").length;
    if (highTotal > 0) {
        if (highDone === highTotal) {
            lines.push(`所有 ${highTotal} 项重点事项均已收口。`);
        } else if (highDone > 0) {
            lines.push(`重点事项完成 ${highDone}/${highTotal}，剩余项已记录到后续计划。`);
        } else {
            lines.push(`${highTotal} 项重点事项尚未完成，明日需优先突破。`);
        }
    }

    // 时长投入
    if (stats.doneDuration > 0) {
        lines.push(`实际有效投入约 ${durationToHuman(stats.doneDuration)}。`);
    }

    return lines.join("");
}

/**
 * 自动生成明日重点
 *
 * 优先级：未完成的高优先级任务 > 中优先级任务 > 排程溢出的任务
 * 至多 3 项
 */
function autoTomorrow(pending) {
    if (pending.length === 0) {
        return "今日工作已全部完成，明日可继续推进项目计划中的下一阶段事项。";
    }

    const order = { high: 0, medium: 1, low: 2 };
    const sorted = [...pending].sort((a, b) => {
        if (order[a.priority] !== order[b.priority]) return order[a.priority] - order[b.priority];
        // 同优先级里：长任务先做
        return (b.duration || 0) - (a.duration || 0);
    });

    const top = sorted.slice(0, 3);
    const lines = top.map((t, i) => {
        const proj = findProject(t.projectId);
        const projTag = proj ? `（${proj.name}）` : "";
        return `${i + 1}. 优先继续推进「${t.title}」${projTag}，预计需 ${durationToHuman(t.duration || 30)}`;
    });

    if (sorted.length > 3) {
        lines.push(`其余 ${sorted.length - 3} 项次要任务穿插处理。`);
    }

    return lines.join("\n");
}

/**
 * 渲染预览
 */
function renderReportPreview() {
    const content = generateReport(reportState.format);
    $("#reportPreview").textContent = content;
}

/**
 * 复制到剪贴板
 */
async function copyReport() {
    const content = generateReport(reportState.format);
    try {
        await navigator.clipboard.writeText(content);
        toast("已复制到剪贴板");
    } catch (e) {
        // 降级方案：使用 textarea
        const ta = document.createElement("textarea");
        ta.value = content;
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.select();
        try {
            document.execCommand("copy");
            toast("已复制到剪贴板");
        } catch (err) {
            toast("复制失败，请手动选择文本");
        }
        document.body.removeChild(ta);
    }
}

/**
 * 下载为 .md 文件
 */
function downloadReport() {
    const content = generateReport("md");
    const date = reportState.date || todayStr();
    const author = $("#reportAuthor").value.trim();
    const filename = `工作日报_${date}${author ? "_" + author : ""}.md`;

    const blob = new Blob([content], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    toast(`已下载 ${filename}`);
}

// ============ AI 集成 ============
/**
 * AI 设置加载/保存
 */
function loadAiSettings() {
    try {
        const raw = localStorage.getItem(AI_SETTINGS_KEY);
        if (!raw) return;
        const data = JSON.parse(raw);
        Object.assign(aiState, data);
    } catch {}
}

function saveAiSettings() {
    try {
        localStorage.setItem(AI_SETTINGS_KEY, JSON.stringify(aiState));
    } catch {}
}

/**
 * 是否可用 AI: 启用 + 有 key
 */
function aiAvailable() {
    return aiState.enabled && aiState.apiKey && aiState.baseUrl && aiState.model;
}

/**
 * 调用 AI 聊天接口
 * @param {Array} messages [{role, content}]
 * @param {Object} opts {temperature, maxTokens, json}
 * @returns {Promise<string>} 模型返回的文本
 */
async function aiChat(messages, opts = {}) {
    if (!aiAvailable()) throw new Error("AI 未配置");

    const provider = AI_PROVIDERS[aiState.provider] || AI_PROVIDERS.custom;
    const format = provider.format || "openai";

    const temperature = opts.temperature ?? 0.3;
    const maxTokens = opts.maxTokens ?? 1500;
    const expectJson = !!opts.json;

    if (format === "anthropic") {
        return aiChatAnthropic(messages, { temperature, maxTokens, expectJson });
    }
    return aiChatOpenAI(messages, { temperature, maxTokens, expectJson });
}

async function aiChatOpenAI(messages, { temperature, maxTokens, expectJson }) {
    const url = aiState.baseUrl.replace(/\/+$/, "") + "/chat/completions";

    // 第一次按设定参数请求
    const result = await tryOpenAIRequest(url, messages, { temperature, maxTokens, expectJson });
    if (result.ok) return result.content;

    const errBody = (result.body || "").toLowerCase();
    const isClientError = result.status >= 400 && result.status < 500;

    // 智能重试: 遇到客户端错误时尝试"宽松模式"——一次性去掉所有可能不被支持的参数
    // 这覆盖了:
    //   - temperature 必须为 1 (推理类模型)
    //   - 不支持 response_format / json_object (大部分非 OpenAI 系模型)
    //   - max_tokens 字段名不一致
    if (isClientError) {
        // 第二次:宽松重试(temperature=1, 不要 JSON mode)
        // 同时在 messages 里强化一句"必须返回 JSON"以补偿丢失的 JSON mode
        const fallbackMessages = expectJson ? reinforceJsonInMessages(messages) : messages;
        const retry = await tryOpenAIRequest(url, fallbackMessages, {
            temperature: 1,
            maxTokens,
            expectJson: false,
        });
        if (retry.ok) return retry.content;

        // 第三次:再试 max_completion_tokens 字段(部分新模型)
        if ((retry.body || "").toLowerCase().includes("max_completion")) {
            const retry2 = await tryOpenAIRequest(url, fallbackMessages, {
                temperature: 1,
                maxTokens,
                expectJson: false,
                useCompletionTokens: true,
            });
            if (retry2.ok) return retry2.content;
            throw new Error(formatAiError(retry2.status, retry2.body));
        }

        throw new Error(formatAiError(retry.status, retry.body));
    }

    throw new Error(formatAiError(result.status, result.body));
}

// 在 messages 中追加"必须返回 JSON"的强调,补偿没有 JSON mode
function reinforceJsonInMessages(messages) {
    return messages.map((m, i) => {
        if (m.role === "system") {
            return {
                ...m,
                content: m.content + "\n\n【极其重要】不要有任何前后文、解释、markdown 标记。直接以 { 开头,以 } 结尾,只输出有效的 JSON。",
            };
        }
        if (m.role === "user" && i === messages.length - 1) {
            return {
                ...m,
                content: m.content + "\n\n直接返回 JSON,不要 ```json 包裹,不要解释。",
            };
        }
        return m;
    });
}

async function tryOpenAIRequest(url, messages, { temperature, maxTokens, expectJson, useCompletionTokens }) {
    const body = {
        model: aiState.model,
        messages,
        temperature,
    };
    if (useCompletionTokens) {
        body.max_completion_tokens = maxTokens;
    } else {
        body.max_tokens = maxTokens;
    }
    if (expectJson) {
        body.response_format = { type: "json_object" };
    }

    let resp;
    try {
        resp = await fetch(url, {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                Authorization: `Bearer ${aiState.apiKey}`,
            },
            body: JSON.stringify(body),
        });
    } catch (e) {
        return { ok: false, status: 0, body: String(e.message || e) };
    }

    if (!resp.ok) {
        const text = await resp.text().catch(() => "");
        return { ok: false, status: resp.status, body: text };
    }
    const data = await resp.json();
    // 兼容多种返回结构:
    //   - 普通模型: choices[0].message.content
    //   - 推理类模型: 有时 content 在 reasoning_content,有时在 content,有时是数组
    //   - 部分服务商把 content 放进 text 字段
    const choice = data?.choices?.[0];
    const msg = choice?.message;
    let content = "";
    if (msg) {
        if (typeof msg.content === "string" && msg.content.length > 0) {
            content = msg.content;
        } else if (Array.isArray(msg.content)) {
            // 数组形式: [{type:"text", text:"..."}]
            content = msg.content
                .map((c) => (typeof c === "string" ? c : (c?.text || "")))
                .join("");
        } else if (typeof msg.reasoning_content === "string" && msg.reasoning_content.length > 0) {
            // 推理模型把答案放在 reasoning_content
            content = msg.reasoning_content;
        }
    }
    if (!content && typeof choice?.text === "string") content = choice.text;
    if (!content) {
        // 把原始 response 一部分抛出来,方便排查
        return { ok: false, status: resp.status, body: "AI 返回空内容,原始响应: " + JSON.stringify(data).slice(0, 300) };
    }
    return { ok: true, content };
}

async function aiChatAnthropic(messages, { temperature, maxTokens, expectJson }) {
    // Anthropic 用 system + messages 分离
    const system = messages.find((m) => m.role === "system")?.content || "";
    const userMessages = messages.filter((m) => m.role !== "system");

    let body = {
        model: aiState.model,
        max_tokens: maxTokens,
        temperature,
        messages: userMessages,
    };
    if (system) body.system = system;
    if (expectJson) {
        // Anthropic 没有原生 JSON mode,在 system 里强调
        body.system = (body.system || "") + "\n\n严格按 JSON 格式返回,不要任何额外说明。";
    }

    const url = aiState.baseUrl.replace(/\/+$/, "") + "/messages";
    const resp = await fetch(url, {
        method: "POST",
        headers: {
            "Content-Type": "application/json",
            "x-api-key": aiState.apiKey,
            "anthropic-version": "2023-06-01",
            "anthropic-dangerous-direct-browser-access": "true",
        },
        body: JSON.stringify(body),
    });

    if (!resp.ok) {
        const text = await resp.text().catch(() => "");
        throw new Error(formatAiError(resp.status, text));
    }
    const data = await resp.json();
    const content = data?.content?.[0]?.text;
    if (!content) throw new Error("AI 返回空内容");
    return content;
}

/**
 * 把 HTTP 错误格式化成中文友好提示
 */
function formatAiError(status, body) {
    const lower = (body || "").toLowerCase();

    // 余额不足
    if (lower.includes("insufficient balance") || lower.includes("insufficient_quota") ||
        lower.includes("余额不足") || lower.includes("balance")) {
        return "余额不足:你的账户被暂停,请去服务商控制台充值或检查套餐";
    }

    // 认证失败
    if (status === 401 || lower.includes("invalid_authentication") || lower.includes("invalid api key") ||
        lower.includes("unauthorized")) {
        return "API Key 无效:请检查填的 key 是否正确(常见原因:复制不完整、用错了服务商的 key、key 已撤销)";
    }

    // 权限/欠费
    if (status === 403 || lower.includes("permission") || lower.includes("forbidden")) {
        return "权限不足:可能账户未激活、模型未开通、或地区受限";
    }

    // 限流
    if (status === 429 && !lower.includes("balance") && !lower.includes("insufficient")) {
        return "请求过于频繁:稍等 30 秒再试";
    }

    // 模型不存在
    if (status === 404 || lower.includes("model_not_found") || lower.includes("model not found")) {
        return "模型 ID 不存在:请检查模型名是否正确(参考服务商最新的模型列表)";
    }

    // 上下文过长
    if (lower.includes("context") && (lower.includes("length") || lower.includes("limit"))) {
        return "输入文本太长:请减少输入或换更大上下文的模型";
    }

    // 网络/超时
    if (status >= 500) {
        return `服务端错误(HTTP ${status}):服务商可能在维护,稍后重试`;
    }

    // 兜底:截短显示
    return `HTTP ${status}:${(body || "").slice(0, 150)}`;
}

/**
 * 测试 AI 连接
 * @returns {Promise<{ok:boolean, message:string}>}
 */
async function aiTestConnection() {
    if (!aiState.baseUrl) return { ok: false, message: "Base URL 未填" };
    if (!aiState.apiKey) return { ok: false, message: "API Key 未填" };
    if (!aiState.model) return { ok: false, message: "模型 ID 未填" };

    try {
        const r = await aiChat([{ role: "user", content: "回复 OK 两个字符即可" }], { maxTokens: 20 });
        return { ok: true, message: `连接成功:${r.trim().slice(0, 20)}` };
    } catch (e) {
        return { ok: false, message: e.message };
    }
}

/**
 * AI 缓存:按 key 存,带过期时间
 */
function aiCacheGet(key) {
    if (aiState.cacheHours <= 0) return null;
    try {
        const raw = localStorage.getItem(AI_CACHE_KEY);
        if (!raw) return null;
        const cache = JSON.parse(raw);
        const entry = cache[key];
        if (!entry) return null;
        const age = (Date.now() - entry.t) / 1000 / 3600;
        if (age > aiState.cacheHours) return null;
        return entry.v;
    } catch {
        return null;
    }
}

function aiCacheSet(key, value) {
    if (aiState.cacheHours <= 0) return;
    try {
        const raw = localStorage.getItem(AI_CACHE_KEY);
        const cache = raw ? JSON.parse(raw) : {};
        cache[key] = { t: Date.now(), v: value };
        // 简单清理: 超过 200 条删一半最老的
        const keys = Object.keys(cache);
        if (keys.length > 200) {
            keys.sort((a, b) => cache[a].t - cache[b].t);
            for (let i = 0; i < 100; i++) delete cache[keys[i]];
        }
        localStorage.setItem(AI_CACHE_KEY, JSON.stringify(cache));
    } catch {}
}

/**
 * 用 AI 解析自然语言 → 任务列表
 * 失败时返回 null,调用方应回退到 planFromText
 */
async function aiPlanFromText(input) {
    if (!aiAvailable() || !input.trim()) return null;

    const cacheKey = `plan:${aiState.model}:${hashString(input)}`;
    const cached = aiCacheGet(cacheKey);
    if (cached) return cached;

    const sys = `你是一个资深时间管理顾问,把用户的自然语言计划转成具体可执行的任务列表。

【核心原则】
- 时长按真实工作量估,不要套用"15-30 分钟"等人为限制
- 简单任务(回封邮件、看个新闻)就 5-15 分钟,别强行拉长
- 中等任务(写个简短回复、改一处代码)15-45 分钟
- 深度任务(写报告、修复复杂 bug、做方案)可以 60-180 分钟,允许长任务存在
- 标题精炼(4-14 字),去掉量词、修饰前缀、语气词

【拆解规则】
- 是否拆子任务由你判断,不强求每个任务都拆
- 简单任务直接一项,不要硬凑成多步骤
- 复杂任务(预计超过 60 分钟、或天然有阶段性的)才拆
- 拆的子任务时长按实际需要,不要平均分

【识别要点】
- 时间锚点:"10 点开会" → lockedAt: "10:00"
- 优先级:"紧急/必须/重点" → high; "顺便/有空" → low
- 批量:"一批/一堆" → 时长长一些(40-60 分钟); "一个/一封" → 短一些
- 处所/对象:"和张总开会" 标题就是"和张总开会",别加"会前准备"等套话

【时长估算示例(供参考,请基于实际任务调整)】
- 看一篇推文:5-10 分钟
- 回 1 封邮件:5-10 分钟
- 回一批邮件:30-60 分钟
- 修一个简单 typo bug:15 分钟
- 修一个复杂 bug(需要复现+定位+修):60-120 分钟
- 写一个产品周报:30-45 分钟
- 写一份完整的季度汇报 PPT:120-240 分钟(可拆)
- 一场 1 小时的会议:60 分钟
- 跑步 30 分钟:30 分钟

【返回格式 - 严格 JSON】
{
  "tasks": [
    {
      "title": "任务标题",
      "kind": "report|code|fix|meeting|email|comm|design|review|doc|research|data|learn|plan|exercise|general 之一",
      "priority": "high|medium|low",
      "duration": 数字(分钟,5-240 都可以),
      "lockedAt": "HH:MM 或 null",
      "subtasks": [
        { "name": "子步骤名", "duration": 数字, "lockedAt": "HH:MM 或 null" }
      ]
    }
  ]
}
不需要拆解时 subtasks 为空数组 []。子任务时长之和应等于任务总时长。`;

    const usr = `用户的计划:\n\n${input}\n\n请按真实工作量估时,简单任务别硬拆,复杂任务才拆。返回 JSON。`;

    try {
        const txt = await aiChat([
            { role: "system", content: sys },
            { role: "user", content: usr },
        ], { temperature: 0.3, maxTokens: 2000, json: true });

        // 解析 JSON(支持 markdown 包裹、前后多余文字)
        const parsed = extractJson(txt);
        if (!parsed || !Array.isArray(parsed.tasks)) throw new Error("AI 返回结构错误");

        // 转换为内部格式
        const tasks = aiTasksToInternal(parsed.tasks);
        const result = { tasks, refinedList: parsed.tasks, source: "ai" };
        aiCacheSet(cacheKey, result);
        return result;
    } catch (e) {
        console.warn("AI 解析失败:", e);
        return null;
    }
}

// 把 AI 返回的任务结构转成内部 task 列表
function aiTasksToInternal(aiTasks) {
    const out = [];
    for (const at of aiTasks) {
        const baseTitle = (at.title || "未命名").trim();
        const kind = at.kind || "general";
        const priority = at.priority || "medium";
        const lockedAt = parseTimeStr(at.lockedAt);

        if (Array.isArray(at.subtasks) && at.subtasks.length > 0) {
            // 拆成子任务
            at.subtasks.forEach((sub, i) => {
                const subLockedAt = parseTimeStr(sub.lockedAt) ?? (i === 0 ? lockedAt : null);
                out.push({
                    title: `${baseTitle} · ${sub.name || `第 ${i + 1} 步`}`,
                    parentTitle: baseTitle,
                    stepIndex: i,
                    kind,
                    priority,
                    duration: parseInt(sub.duration) || 25,
                    lockedAt: subLockedAt,
                });
            });
        } else {
            out.push({
                title: baseTitle,
                parentTitle: "",
                stepIndex: null,
                kind,
                priority,
                duration: parseInt(at.duration) || 30,
                lockedAt,
            });
        }
    }
    return out;
}

function parseTimeStr(s) {
    if (!s || typeof s !== "string") return null;
    const m = s.match(/^(\d{1,2})[:：](\d{2})$/);
    if (!m) return null;
    return parseInt(m[1], 10) * 60 + parseInt(m[2], 10);
}

/**
 * 用 AI 给任务生成专属建议
 * 失败时返回 null,调用方应回退到 getSuggestionsFor
 */
async function aiSuggestionsFor(task, opts = {}) {
    if (!aiAvailable()) return null;

    // 缓存 key 包含任务关键字段(改了任何一个就重新生成)
    const cacheKey = `sug:${aiState.model}:${hashString(JSON.stringify({
        title: task.title,
        kind: task.kind,
        duration: task.duration,
        priority: task.priority,
        parent: task.parentTitle,
    }))}`;
    if (!opts.bypassCache) {
        const cached = aiCacheGet(cacheKey);
        if (cached) return cached;
    }

    const ctx = [];
    if (task.priority === "high") ctx.push("高优先级");
    if (task.priority === "low") ctx.push("低优先级");
    if (task.duration >= 60) ctx.push(`长任务(${task.duration}分钟)`);
    if (task.duration < 30) ctx.push("短任务");
    if (task.startMin != null) {
        const h = Math.floor(task.startMin / 60);
        if (h < 12) ctx.push("安排在上午");
        else if (h >= 13) ctx.push("安排在下午");
    }
    if (task.parentTitle) ctx.push(`是「${task.parentTitle}」的一个子步骤`);

    const sys = `你是一位资深的领域专家+实战教练,你要为一个**具体的、单一的**工作任务给出**强针对性**的执行建议。

【最重要的原则——禁止做的事】
1. 严禁套话:"番茄钟、保持专注、关掉通知、列大纲、25 分钟休息" 这些通用词永远不要出现
2. 严禁泛泛而谈:"先理清思路再动手" 这种话毫无信息量,禁止
3. 严禁套用模板:不同任务标题应得到完全不同的建议,如果你给"修登录bug"和"写 PPT"的建议看起来一样,你就失败了
4. 严禁陈词滥调:"二八法则、番茄工作法、SMART 原则" 等管理类口号别提
5. 不要列出所有可能性,只给最关键的 1-3 条

【必须做的事】
1. **针对任务标题里的具体名词**(比如"登录bug" → 谈具体的认证流程、token、cookie、跨域等;"Q3汇报 PPT" → 谈具体的章节结构、数据呈现方式、时长控制)
2. **给具体方法、工具名、命令、配置项**(比如 git bisect、Network 面板看 401、Chrome DevTools 的 Performance 面板)
3. **给数字**(比如"控制在 12-15 页"、"打开 5 倍速通读")
4. **给可立即验证的步骤**

【任务理解】
- 仔细解读任务标题里的关键词
- 标题如果有 bug/故障/排查,谈具体技术排查路径
- 标题如果有 PPT/汇报/演讲,谈具体内容组织和呈现技巧
- 标题如果有方案/设计,谈具体方案评估维度和取舍
- 标题如果有学习/调研某项技术,谈那项技术的具体学习路径

【输出格式】
JSON,四类建议:
- ideas (思路): 1-3 条,如何攻克这个具体任务的核心思路
- efficiency (效率): 1-3 条,这类任务的具体效率技巧、工具、命令
- pitfalls (避坑): 1-3 条,这类任务最容易掉的陷阱、坑(具体的坑,不是"别拖延"这种)
- done (完成标准): 1-2 条,这个具体任务"做完了"的可验证标志

每条 30-100 字,中文,第二人称"你",直接、专业。

严格 JSON 格式:
{
  "ideas":      [{"text": "..."}, ...],
  "efficiency": [{"text": "..."}, ...],
  "pitfalls":   [{"text": "..."}, ...],
  "done":       [{"text": "..."}, ...]
}`;

    const usr = `任务:${task.title}
类型:${task.kind || "未分类"}
预计时长:${task.duration} 分钟
优先级:${task.priority}
${ctx.length > 0 ? "上下文:" + ctx.join("、") : ""}

请基于"${task.title}"这个具体任务,给出强针对性的建议。再次强调:不要套话,不要番茄钟、列大纲这种泛泛而谈,要针对任务标题里的具体名词给出真正有用的方法、工具、步骤。`;

    try {
        const txt = await aiChat([
            { role: "system", content: sys },
            { role: "user", content: usr },
        ], { temperature: 0.7, maxTokens: 1500, json: true });

        const parsed = extractJson(txt);

        const result = {
            ideas: (parsed.ideas || []).map((it, i) => ({ id: `ai_i${i}`, text: it.text || it })),
            efficiency: (parsed.efficiency || []).map((it, i) => ({ id: `ai_e${i}`, text: it.text || it })),
            pitfalls: (parsed.pitfalls || []).map((it, i) => ({ id: `ai_p${i}`, text: it.text || it })),
            done: (parsed.done || []).map((it, i) => ({ id: `ai_d${i}`, text: it.text || it })),
            source: "ai",
        };
        aiCacheSet(cacheKey, result);
        return result;
    } catch (e) {
        console.warn("AI 建议生成失败:", e);
        return null;
    }
}

// 简单字符串哈希(djb2)
function hashString(s) {
    let h = 5381;
    for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
    return Math.abs(h).toString(36);
}

/**
 * 从任意文本里鲁棒地提取 JSON 对象。
 * 处理:
 *   - ```json ... ``` markdown 包裹
 *   - 前后有解释文字: "好的,这是结果: { ... } 希望对你有帮助"
 *   - 多个 JSON 块: 取第一个完整的
 * 失败抛 SyntaxError
 */
function extractJson(text) {
    if (!text || typeof text !== "string") throw new SyntaxError("AI 返回为空");
    let s = text.trim();

    // 去掉 markdown 代码块标记
    s = s.replace(/^```(?:json|JSON)?\s*\n?/, "").replace(/\n?```\s*$/, "").trim();

    // 直接尝试解析
    try { return JSON.parse(s); } catch {}

    // 从第一个 { 到匹配的 } 提取(支持嵌套)
    const start = s.indexOf("{");
    if (start < 0) throw new SyntaxError("AI 返回中找不到 JSON 对象");

    // 找匹配的 } (考虑字符串中的转义)
    let depth = 0;
    let inString = false;
    let escape = false;
    for (let i = start; i < s.length; i++) {
        const ch = s[i];
        if (escape) { escape = false; continue; }
        if (ch === "\\") { escape = true; continue; }
        if (ch === '"' && !escape) { inString = !inString; continue; }
        if (inString) continue;
        if (ch === "{") depth++;
        else if (ch === "}") {
            depth--;
            if (depth === 0) {
                const candidate = s.slice(start, i + 1);
                try { return JSON.parse(candidate); } catch {}
                break;
            }
        }
    }

    throw new SyntaxError("AI 返回的 JSON 格式不正确: " + s.slice(0, 100));
}

// ============ 设置弹窗 ============
function openSettingsModal() {
    const modal = $("#settingsModal");
    // 填入当前值
    $("#aiEnabledChk").checked = aiState.enabled;
    $("#aiProvider").value = aiState.provider;
    $("#aiBaseUrl").value = aiState.baseUrl;
    $("#aiApiKey").value = aiState.apiKey;
    $("#aiModel").value = aiState.model;
    $("#aiFallbackChk").checked = aiState.fallback;
    $("#aiCacheHours").value = String(aiState.cacheHours);
    refreshAiModelSuggestions();
    $("#aiTestStatus").textContent = "";
    $("#aiTestStatus").className = "settings-status";
    modal.classList.add("show");
}

function refreshAiModelSuggestions() {
    const provider = AI_PROVIDERS[$("#aiProvider").value] || AI_PROVIDERS.custom;
    const box = $("#aiModelSuggestions");
    if (!box) return;
    if (provider.suggestedModels && provider.suggestedModels.length > 0) {
        box.innerHTML = "推荐:" + provider.suggestedModels
            .map((m) => `<button type="button" class="model-chip" data-model="${escapeHTML(m)}">${escapeHTML(m)}</button>`)
            .join("");
        box.style.display = "block";
        box.querySelectorAll(".model-chip").forEach((b) => {
            b.addEventListener("click", () => { $("#aiModel").value = b.dataset.model; });
        });
    } else {
        box.style.display = "none";
    }
}

function bindSettingsEvents() {
    $("#openSettingsBtn")?.addEventListener("click", openSettingsModal);
    $("#openHelpBtn")?.addEventListener("click", () => {
        $("#helpModal").classList.add("show");
    });

    // 服务商切换 → 自动填默认 baseUrl 和 model 建议
    $("#aiProvider")?.addEventListener("change", (e) => {
        const p = AI_PROVIDERS[e.target.value];
        if (p) {
            $("#aiBaseUrl").value = p.baseUrl;
            $("#aiModel").value = p.defaultModel;
        }
        refreshAiModelSuggestions();
    });

    // 测试连接
    $("#aiTestBtn")?.addEventListener("click", async () => {
        // 临时把表单值同步到 aiState 测试
        const backup = { ...aiState };
        aiState.provider = $("#aiProvider").value;
        aiState.baseUrl = $("#aiBaseUrl").value.trim();
        aiState.apiKey = $("#aiApiKey").value.trim();
        aiState.model = $("#aiModel").value.trim();
        aiState.enabled = true;

        const status = $("#aiTestStatus");
        status.textContent = "测试中...";
        status.className = "settings-status pending";

        const r = await aiTestConnection();
        Object.assign(aiState, backup); // 还原

        status.textContent = r.message;
        status.className = "settings-status " + (r.ok ? "ok" : "fail");
    });

    // 保存
    $("#saveSettingsBtn")?.addEventListener("click", () => {
        aiState.enabled = $("#aiEnabledChk").checked;
        aiState.provider = $("#aiProvider").value;
        aiState.baseUrl = $("#aiBaseUrl").value.trim();
        aiState.apiKey = $("#aiApiKey").value.trim();
        aiState.model = $("#aiModel").value.trim();
        aiState.fallback = $("#aiFallbackChk").checked;
        aiState.cacheHours = parseInt($("#aiCacheHours").value, 10) || 0;

        saveAiSettings();
        closeModal("settingsModal");
        toast("设置已保存", "success");
    });
}

// ============ 启动 ============
// ============ 启动 ============
function init() {
    load();
    loadAiSettings();
    seedIfEmpty();
    bindEvents();
    bindSettingsEvents();
    render();

    // 每分钟检查一次日期变化
    setInterval(() => {
        if (state.currentView === "today") render();
    }, 60000);
}

document.addEventListener("DOMContentLoaded", init);
