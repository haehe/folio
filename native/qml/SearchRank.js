.pragma library

function escapeHtml(s){
    return String(s||"").replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;")
}

function tierMeta(tier){
    if(tier===1)return {tier:1,label:"标题/缩略命中",color:"#3b82f6"}
    if(tier===2)return {tier:2,label:"正文内容命中",color:"#10b981"}
    if(tier===3)return {tier:3,label:"模糊匹配",color:"#f59e0b"}
    return {tier:0,label:"",color:"transparent"}
}

function levenshtein(a,b,maxDist){
    const m=a.length,n=b.length
    if(Math.abs(m-n)>maxDist)return maxDist+1
    let prev=[]
    for(let j=0;j<=n;j++)prev[j]=j
    for(let i=1;i<=m;i++){
        let cur=[i],rowMin=cur[0]
        const ca=a.charCodeAt(i-1)
        for(let j=1;j<=n;j++){
            const cost=ca===b.charCodeAt(j-1)?0:1
            const v=Math.min(prev[j]+1,cur[j-1]+1,prev[j-1]+cost)
            cur[j]=v
            if(v<rowMin)rowMin=v
        }
        if(rowMin>maxDist)return maxDist+1
        prev=cur
    }
    return prev[n]
}

// 计算模糊匹配分数与最佳命中区间 [start, end)；不命中返回 {score:0, start:-1, end:-1}。
function fuzzyMatch(text,rawQ){
    const src=String(text||"")
    const lower=src.toLowerCase()
    const qCompact=String(rawQ||"").toLowerCase().replace(/\s+/g,"")
    if(!src||qCompact.length<2)return {score:0,start:-1,end:-1}

    let bestScore=0,bestStart=-1,bestEnd=-1

    // 1) 紧凑子序列匹配（要求跨度不过大，避免长段文字误命中）
    const maxSpan=qCompact.length*3+4
    let from=0
    while(from<lower.length){
        const firstIdx=lower.indexOf(qCompact[0],from)
        if(firstIdx<0)break
        let j=1,pos=firstIdx+1,contig=0,prevPos=firstIdx
        while(j<qCompact.length){
            const hit=lower.indexOf(qCompact[j],pos)
            if(hit<0||hit-firstIdx>maxSpan)break
            if(hit===prevPos+1)contig++
            prevPos=hit;pos=hit+1;j++
        }
        if(j===qCompact.length){
            const span=prevPos-firstIdx+1
            let score=20+contig*8-Math.max(0,span-qCompact.length)
            if(firstIdx===0||/[\s_\-/(（\[,，.。]/.test(lower[firstIdx-1]))score+=12
            if(score>bestScore){bestScore=score;bestStart=firstIdx;bestEnd=prevPos+1}
        }
        from=firstIdx+1
    }

    // 2) 单词级编辑距离匹配（支持拼写错 1~2 个字符，例如 characristic vs characteristic）
    if(qCompact.length>=3){
        const maxDist=qCompact.length>=6?2:1
        const wordRe=/[A-Za-z0-9\u4e00-\u9fff]+/g
        let m
        while((m=wordRe.exec(lower))){
            const w=m[0]
            if(w.length<2||Math.abs(w.length-qCompact.length)>maxDist)continue
            const d=levenshtein(w,qCompact,maxDist)
            if(d<=maxDist){
                const score=45-d*14
                if(score>bestScore){bestScore=score;bestStart=m.index;bestEnd=m.index+w.length}
            }
        }
    }

    return {score:bestScore,start:bestStart,end:bestEnd}
}

function buildSnippetHtml(body,rawQ,fuzzy){
    const flat=String(body||"").replace(/\s+/g," ").trim()
    if(!flat)return ""
    const q=String(rawQ||"").trim().toLowerCase()
    if(!q)return ""
    let s=-1,e=-1
    if(!fuzzy){
        const idx=flat.toLowerCase().indexOf(q)
        if(idx>=0){s=idx;e=idx+q.length}
    }else{
        const fm=fuzzyMatch(flat,q)
        if(fm.score>0){s=fm.start;e=fm.end}
    }
    if(s<0||e<=s)return ""
    const ctxStart=Math.max(0,s-26)
    const ctxEnd=Math.min(flat.length,e+54)
    const prefix=ctxStart>0?"…":""
    const suffix=ctxEnd<flat.length?"…":""
    const before=escapeHtml(flat.slice(ctxStart,s))
    const hit=escapeHtml(flat.slice(s,e))
    const after=escapeHtml(flat.slice(e,ctxEnd))
    return prefix+before+"<font color=\"#3b82f6\"><b>"+hit+"</b></font>"+after+suffix
}

// 统一三层分类：1=标题/缩略命中，2=正文/标签命中，3=模糊匹配，0=未命中。
function classify(item,rawQuery){
    const q=String(rawQuery||"").trim().toLowerCase()
    if(!item||!q)return {tier:0,score:0,snippetHtml:""}
    const title=String(item.placementTitle||item.title||"")
    const titleLow=title.toLowerCase()
    const aliases=Array.isArray(item.aliases)?item.aliases.map(a=>String(a||"")):[]
    const aliasesLow=aliases.map(a=>a.toLowerCase())
    const body=String(item.body||"")
    const bodyLow=body.toLowerCase()
    const tags=Array.isArray(item.tags)?item.tags.map(t=>String(t||"")):[]
    const docTitle=String(item.docTitle||"")

    // Tier 1: 标题或缩略直接命中
    if(titleLow.includes(q)||aliasesLow.some(a=>a.includes(q))){
        let score=100
        if(aliasesLow.includes(q)||titleLow===q)score=300
        else if(aliasesLow.some(a=>a.startsWith(q)))score=240
        else if(titleLow.startsWith(q))score=200
        else score=150-Math.min(40,Math.max(0,titleLow.indexOf(q)))
        return {tier:1,score:score,snippetHtml:""}
    }

    // Tier 2: 正文 / 标签 / 所属文档标题直接命中
    if(bodyLow.includes(q)){
        const idx=bodyLow.indexOf(q)
        return {tier:2,score:100-Math.min(40,Math.floor(idx/40)),snippetHtml:buildSnippetHtml(body,q,false)}
    }
    if(tags.some(t=>t.toLowerCase().includes(q))){
        return {tier:2,score:65,snippetHtml:buildSnippetHtml("#"+tags.join("  #"),q,false)}
    }
    if(docTitle&&docTitle.toLowerCase().includes(q)){
        return {tier:2,score:55,snippetHtml:buildSnippetHtml(docTitle,q,false)}
    }

    // Tier 3: 模糊匹配（长度 >= 2 启用，避免单字噪音）
    if(q.length>=2){
        const titleBlob=title+(aliases.length?" "+aliases.join(" "):"")
        const tm=fuzzyMatch(titleBlob,q)
        const bm=fuzzyMatch(body,q)
        if(tm.score>0||bm.score>0){
            return {
                tier:3,
                score:tm.score*2+bm.score,
                snippetHtml:bm.score>0?buildSnippetHtml(body,q,true):""
            }
        }
    }
    return {tier:0,score:0,snippetHtml:""}
}

function attachTierHeaders(sorted){
    let prevTier=0
    return sorted.map(entry=>{
        const t=entry.tier||0
        const start=t>0&&t!==prevTier
        if(t>0)prevTier=t
        const meta=tierMeta(t)
        return Object.assign({},entry,{
            tierStart:start,
            tierLabel:meta.label,
            tierColor:meta.color
        })
    })
}
