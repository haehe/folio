.pragma library

var TIERS = [
    {
        tier: 0,
        code: "OFF",
        levelTag: "LOCAL",
        name: "Off",
        zhRole: "纯本地",
        shortDesc: "零网络调用，保留本地搜索与盲测",
        tokenDots: "",
        accentLight: "#64748b",
        accentDark: "#94a3b8"
    },
    {
        tier: 1,
        code: "HEBE",
        levelTag: "LV.1",
        name: "Hebe",
        zhRole: "轻辅",
        shortDesc: "降噪双链过滤、基础问答与原子制卡提案",
        tokenDots: "·",
        accentLight: "#3b82f6",
        accentDark: "#60a5fa"
    },
    {
        tier: 2,
        code: "METIS",
        levelTag: "LV.2",
        name: "Metis",
        zhRole: "槽位协作者",
        shortDesc: "含 Lv.1 + Sheet 补全、PDF 拆卡、智能排序、知识梳理与抽考批改",
        tokenDots: "··",
        accentLight: "#0f766e",
        accentDark: "#2dd4bf"
    },
    {
        tier: 3,
        code: "ATHENA",
        levelTag: "LV.3",
        name: "Athena",
        zhRole: "图谱研究伙伴",
        shortDesc: "含 Lv.2 + 多步查库 Agent、双链交错辨析与苏格拉底反问",
        tokenDots: "···",
        accentLight: "#4f46e5",
        accentDark: "#818cf8"
    },
    {
        tier: 4,
        code: "NYX",
        levelTag: "LV.4",
        name: "Nyx",
        zhRole: "全局推演代理",
        shortDesc: "含 Lv.3 + 整篇体检批量提案、模拟卷与 Reasoner 深度综合",
        tokenDots: "····",
        accentLight: "#18181b",
        accentDark: "#c4b5fd"
    }
]

function info(tier) {
    var i = Math.max(0, Math.min(4, Math.round(Number(tier) || 0)))
    return TIERS[i]
}

function accent(tier, dark) {
    var m = info(tier)
    return dark ? m.accentDark : m.accentLight
}
