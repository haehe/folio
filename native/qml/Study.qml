import QtQuick
import QtQuick.Controls
import QtQuick.Layouts
import QtCore
import "OperatorMeta.js" as OpMeta
SidePanel{
    id:hub;objectName:"study"
    property int tab:0
    DraftSlot{id:agenda;mode:"schedule"}
    DraftSlot{id:flash;mode:"flash"}
    property bool filling:false
    function saveScheduleDraft(){
        if(!agenda.supported||!visible||filling)return
        agenda.keep({title:caption.text,id:scheduleId,start:startAt.text,lead:lead.value,
            strong:strong.checked,linked:linked.checked},store.studyStamp())
    }
    function saveFlashDraft(){
        if(!flash.supported||!visible||filling)return
        flash.keep({title:front.text,id:editId,body:back.text,hint:hintField.text,deck:deck},store.studyStamp())
    }
    function resume(d){
        const schedule=d.mode==="schedule"
        let slot=schedule?agenda:flash
        if(!slot.acquire(d._key,store.studyStamp()))return false
        filling=true
        openTab(schedule?1:2)
        const match=d.revision===store.studyStamp()&&!d.conflict
        if(schedule){
            const old=match&&dataView.events.find(e=>e.id===d.id)
            scheduleId=old?old.id:"";priorLink=old?.link||null
            caption.text=d.title||"";startAt.text=d.start||"";lead.value=d.lead||0;strong.checked=!!d.strong;linked.checked=!!d.linked
            caption.forceActiveFocus()
        }else{
            decks.currentIndex=dataView.decks.findIndex(e=>e.id===d.deck)
            editId=match&&dataView.cards.some(e=>e.id===d.id)?d.id:""
            front.text=d.title||"";back.text=d.body||"";hintField.text=d.hint||"";front.forceActiveFocus()
        }
        filling=false
        win.notify(match?"已恢复草稿，请核对后保存":"学习记录已变化，按新条目核对")
        return true
    }
    onClosed:{
        if(!agenda.supported)return
        agenda.end(false);flash.end(false);filling=true
        caption.clear();scheduleId="";priorLink=null;editId="";front.clear();back.clear();hintField.clear()
        startAt.text=localTime(Date.now()+3600000);lead.value=15;strong.checked=false;linked.checked=true
        filling=false
    }
    property var dataView:({decks:[],events:[],cards:[],due:[],summary:{},reminders:[]})
    property var notified:({})
    property var reminder:null
    property string editId:""
    property string scheduleId:""
    property var priorLink:null
    property string focusId:""
    function wakeup(type,d){
        const direct=type==="document.open"
        const target=direct?d.documentId:type==="schedule.open"&&d.scheduleId?
            store.study().events.find(v=>v.id===d.scheduleId)?.link?.documentId:""
        if(target&&win.dataSet.docs.some(v=>v.id===target)){
            store.select(target);win.updateView()
        }else if(direct)win.notify("唤醒的文档不在当前库中")
        if(direct)return
        openTab(type==="schedule.open"?1:2)
        if(d.deckId)decks.currentIndex=dataView.decks.findIndex(v=>v.id===d.deckId)
        if(d.scheduleId){
            focusId=d.scheduleId
            win.afterPage(()=>{
                if(!hub.visible||hub.focusId!==d.scheduleId)return
                let row=events.itemAt(hub.dataView.events.findIndex(v=>v.id===hub.focusId))
                if(row)scroll.contentItem.contentY=Math.max(0,Math.min(row.mapToItem(scroll.contentItem,0,0).y,scroll.contentHeight-scroll.height))
            })
        }
    }
    function selectDeckId(id) {
        const idx = dataView.decks.findIndex(d => d.id === id)
        if (idx >= 0) {
            decks.currentIndex = idx
            revealed = false
            lastGrade = null
        }
    }
    property bool revealed:false
    property int reviewSubTab:0 // 0: 闪卡 SRS, 1: 槽位/图注盲测, 2: AI 抽考
    property string deck:dataView.decks[decks.currentIndex]?.id||""
    readonly property var quiz:dataView.due.find(c=>c.deckId===deck)
    // Provenance map for AI-generated flashcards ({cardId: {partId, docId, title, sheet}})
    property int srcRev:0
    readonly property var cardSourcesMap:{
        const r=srcRev
        if(testing||!win.ready)return Object.create(null)
        try{
            const raw=store.vaultState("flashcard-sources-v1","")
            const obj=raw?JSON.parse(raw):null
            return obj&&typeof obj==="object"?obj:Object.create(null)
        }catch(e){return Object.create(null)}
    }
    readonly property var currentCardSource:quiz&&quiz.id?cardSourcesMap[quiz.id]||null:null
    // Active recall grading state (shared cleanly across subtabs)
    property var lastGrade:null
    property bool grading:false
    property string socraticPrompt:""
    property bool socraticPending:false
    // Local zero-token blind-test state
    property int blindMode:0 // 0: Sheet 槽位盲测, 1: 图注点位遮挡盲测
    property bool blindCurrentDocOnly:true
    property int blindIndex:0
    property bool blindRevealed:false
    property int blindRev:0
    readonly property var slotBlindItems:{
        const r=blindRev
        const ds=win.dataSet
        if(testing||!win.ready)return []
        const out=[]
        const frags=blindCurrentDocOnly?(ds.items||[]):(store.allFragments()||[])
        for(let i=0;i<frags.length;i++){
            const f=frags[i]
            if(!f||f.reference)continue
            const body=String(f.body||"")
            if(!body.trim())continue
            const lines=body.replace(/\r\n/g,"\n").split("\n")
            let curTitle="",curLines=[]
            const flush=()=>{
                if(!curTitle)return
                const clean=curLines.filter(l=>l.trim()&&!/^\s*[-*+]\s*$/.test(l)).join("\n").trim()
                if(clean.length>=6){
                    const hasDoubt=clean.indexOf("??")>=0
                    out.push({
                        partId:f.id,docId:f.docId||ds.id,docTitle:f.docTitle||ds.title,
                        title:f.title||"未命名",sheet:curTitle,answer:clean,
                        priority:hasDoubt?2:1
                    })
                }
                curTitle="";curLines=[]
            }
            for(let j=0;j<lines.length;j++){
                const ln=lines[j]
                if(ln.trim()&&!/^[ \t]/.test(ln)){
                    const m=ln.match(/^[-*+]\s+(.+?)\s*$/)
                    flush()
                    if(m)curTitle=m[1].replace(/[:：]\s*$/,"").trim()
                }else if(curTitle){
                    curLines.push(ln)
                }
            }
            flush()
        }
        out.sort((a,b)=>b.priority-a.priority)
        return out
    }
    readonly property var pinBlindItems:{
        const r=blindRev
        const ds=win.dataSet
        if(testing||!win.ready)return []
        const entries=store.allImagePinEntries(blindCurrentDocOnly?ds.id:"")||[]
        const out=[]
        for(let i=0;i<entries.length;i++){
            const e=entries[i]
            const pins=e.pins||[]
            for(let j=0;j<pins.length;j++){
                out.push({
                    partId:e.partId,docId:e.docId,docTitle:e.docTitle,title:e.title,
                    asset:e.asset,pins:pins,targetPinIndex:j,answer:String(pins[j].text||"")
                })
            }
        }
        return out
    }
    readonly property var activeBlindList:blindMode===0?slotBlindItems:pinBlindItems
    readonly property var activeBlindItem:activeBlindList.length?activeBlindList[blindIndex%activeBlindList.length]:null
    // AI Quiz state (shared 1:1 with StudyQuizOverlay fullscreen mode)
    property var activeQuiz:null
    property int quizIdx:0
    property bool quizLoading:false
    property bool quizShowRef:false
    property var quizScores:[]
    property var quizStates:({})
    property bool quizFinished:false
    property string quizFormatPref:"mixed"
    readonly property var activeQuizQ:activeQuiz&&activeQuiz.questions&&activeQuiz.questions.length?activeQuiz.questions[quizIdx]||null:null
    function setQuizState(qId,nextSt){
        if(!qId)return
        const prev=(quizStates||{})[qId]||{}
        const next=Object.assign({},quizStates||{})
        let recorded=!!prev._recorded
        if(nextSt&&nextSt.submitted&&!recorded&&!testing){
            const qs=(activeQuiz&&activeQuiz.questions)?activeQuiz.questions:[]
            const qObj=qs.find(x=>x&&x.id===qId)
            const srcPid=qObj?String(qObj.sourcePartId||""):""
            if(srcPid){
                try{
                    const raw=store.vaultState("quiz-mastery-v1","{}")
                    const map=raw?JSON.parse(raw):{}
                    const rec=map[srcPid]&&typeof map[srcPid]==="object"?map[srcPid]:{right:0,wrong:0,lastScore:0}
                    const sc=nextSt.grade?Number(nextSt.grade.score):(nextSt.correct?100:0)
                    if(!isNaN(sc)){
                        if(sc>=60)rec.right=(Number(rec.right)||0)+1
                        else rec.wrong=(Number(rec.wrong)||0)+1
                        rec.lastScore=sc
                        map[srcPid]=rec
                        store.setVaultState("quiz-mastery-v1",JSON.stringify(map))
                        recorded=true
                    }
                }catch(e){}
            }
        }
        next[qId]=Object.assign({},nextSt,{_recorded:recorded})
        quizStates=next
    }
    function saveQuizQuestionAsFlashcard(q){
        if(!q)return
        const propId=store.aiCreateProposal({
            segmentId:q.sourcePartId||"quiz",
            docId:win.dataSet.id,proposalType:"add_flashcards",baseContentHash:"new",
            proposedTitle:"抽考巩固 · "+(q.sourceTitle||"复习"),
            proposedBody:"- **Q**："+String(q.prompt||"")+"\n  - **A**："+String(q.referenceAnswer||""),
            proposedPatch:JSON.stringify({
                deckId:hub.deck,deckTitle:(win.dataSet.title||"AI")+" 抽考巩固",
                cards:[{front:String(q.prompt||""),hint:String(q.hint||""),back:String(q.referenceAnswer||""),
                    sourcePartId:String(q.sourcePartId||""),sourceDocId:win.dataSet.id,
                    sourceTitle:String(q.sourceTitle||""),sourceSheet:String(q.sourceSheet||"")}],
                operator:OpMeta.info(ai.injectionTier).name
            }),
            rationale:"来自 AI 抽考巩固"
        })
        if(propId)win.notify("已生成闪卡提案，可在 AI 侧栏「提案」核对加入")
    }
    function quizStats(){
        const qs=(activeQuiz&&activeQuiz.questions)?activeQuiz.questions:[]
        let answered=0,passed=0,sum=0,wrongCount=0
        for(let i=0;i<qs.length;i++){
            const st=(quizStates||{})[qs[i].id]||{}
            if(!st.submitted)continue
            answered++
            const sc=st.grade?Number(st.grade.score):(st.correct?100:0)
            sum+=isNaN(sc)?0:sc
            if(sc>=60)passed++
            else wrongCount++
        }
        return {total:qs.length,answered:answered,passed:passed,wrongCount:wrongCount,avgScore:answered>0?Math.round(sum/answered):0}
    }
    function saveWrongQuizQuestionsAsFlashcards(){
        const qs=(activeQuiz&&activeQuiz.questions)?activeQuiz.questions:[]
        const cards=[],prev=[]
        for(let i=0;i<qs.length;i++){
            const q=qs[i]
            const st=(quizStates||{})[q.id]||{}
            const sc=st.grade?Number(st.grade.score):(st.submitted?(st.correct?100:0):-1)
            if(sc<0||sc>=60)continue
            cards.push({front:String(q.prompt||""),hint:String(q.hint||""),back:String(q.referenceAnswer||""),
                sourcePartId:String(q.sourcePartId||""),sourceDocId:win.dataSet.id,
                sourceTitle:String(q.sourceTitle||""),sourceSheet:String(q.sourceSheet||"")})
            prev.push("- **Q**："+String(q.prompt||"")+"\n  - **A**："+String(q.referenceAnswer||""))
        }
        if(!cards.length)return
        const propId=store.aiCreateProposal({
            segmentId:"quiz:wrong:"+win.dataSet.id,
            docId:win.dataSet.id,proposalType:"add_flashcards",baseContentHash:"new",
            proposedTitle:(activeQuiz?.title||"抽考")+" · 错题闪卡 ("+cards.length+")",
            proposedBody:prev.join("\n"),
            proposedPatch:JSON.stringify({
                deckId:hub.deck,deckTitle:(win.dataSet.title||"AI")+" 错题巩固",
                cards:cards,count:cards.length,operator:OpMeta.info(ai.injectionTier).name
            }),
            rationale:"来自本次抽考错题结算"
        })
        if(propId)win.notify("已打包 "+cards.length+" 道错题为闪卡提案，请在 AI 侧栏核对采纳")
    }
    function jumpToFragment(docId,partId,sheetName){
        if(!partId)return
        win.openFragmentAt(docId,partId,-1)
        if(sheetName)Qt.callLater(()=>{if(typeof editor!=="undefined"&&editor&&editor.openSheetKey)editor.openSheetKey(sheetName)})
    }
    function convertBlindToFlashcard(){
        const item=activeBlindItem
        if(!item)return
        let targetDeck=hub.deck
        if(!targetDeck){
            const name=(win.dataSet.title||"盲测巩固")+" 闪卡"
            if(!hub.mutate("addDeck",[name]))return
            const found=dataView.decks.find(d=>d.title===name)
            targetDeck=found?found.id:(dataView.decks[0]?.id||"")
        }
        if(!targetDeck)return
        const q=blindMode===0?("【"+item.title+"】· "+item.sheet):("【图注盲测】"+item.title+" 标记点 #"+(item.targetPinIndex+1))
        if(hub.mutate("addFlashcard",[{deckId:targetDeck,front:q,hint:blindMode===0?"按你的 Sheet 槽位回忆核心要点":"",back:item.answer}])){
            win.notify("已转为 SRS 闪卡")
        }
    }
    property var clock:({phase:"idle",remainingSec:0,paused:false,goal:""})
    property real stamp:Date.now()
    readonly property bool running:["study","rest"].includes(clock.phase)
    readonly property int remaining:running&&!clock.paused?Math.max(0,Math.ceil((clock.end-stamp)/1000)):clock.remainingSec
    property bool remote:false
    property string remoteProfile:""
    property bool quiet:false
    readonly property bool awaiting:!!clock.awaitingOutcome
    Timer{id:replyWait;interval:5000;onTriggered:win.notify("未收到桌宠的计时状态，请检查连接") }
    property var feed:null
    property string removeId:""
    Settings{id:local;category:store.profile+"/study";property string saved:""}
    function restore(){
        replyWait.stop();remoteProfile="";quiet=false;reminder=null;notified={};remote=false;editId="";revealed=false
        feed=null;focusId="";scheduleId="";goal.clear();caption.clear();front.clear();hintField.clear();back.clear();deckName.clear()
        stamp=Date.now()
        try{clock=JSON.parse(testing?"":store.vaultState("study-saved",""))}catch(e){clock={phase:"idle",remainingSec:0,paused:false,goal:""}}
        if(clock?.goal)goal.text=clock.goal
        refresh()
    }
    function setClock(c){
        stamp=Date.now()
        clock=Object.assign({},c,{end:stamp+c.remainingSec*1000})
        if(!testing)store.setVaultState("study-saved",remote||clock.phase==="idle"?"":JSON.stringify(clock))
    }
    function requestTimer(name,data){
        if(!pet.online)return false
        replyWait.restart()
        pet.event("pomodoro."+name,data)
        return true
    }
    function start(rest,replace){
        let min=rest?pauseLength.value:length.value
        if((!running||remote)&&requestTimer(rest?"startBreak":"start",rest?{minutes:min}:
            {minutes:min,goal:goal.text,mode:replace?"replace":"start_or_attach",
             link:{kind:"document",documentId:win.dataSet.id,title:win.dataSet.title}}))return
        remote=false
        setClock({phase:rest?"rest":"study",remainingSec:min*60,paused:false,goal:rest?"休息":goal.text})
    }
    function pause(){
        if(remote&&requestTimer(clock.paused?"resume":"pause",clock.sessionId?{sessionId:clock.sessionId}:{}))return
        remote=false
        setClock(Object.assign({},clock,{paused:!clock.paused,remainingSec:remaining}))
    }
    function finish(outcome){
        if(remote&&requestTimer(outcome?"reflect":"end",Object.assign(clock.sessionId?{sessionId:clock.sessionId}:{},outcome?{outcome:outcome}:{})))return
        remote=false
        setClock(outcome?Object.assign({},clock,{phase:"choice",remainingSec:0,paused:false,awaitingOutcome:false,outcome:outcome}):
                         {phase:"idle",remainingSec:0,paused:false,goal:""})
        if(outcome==="complete")goal.text=""
    }
    function disconnectTimer(){
        replyWait.stop()
        quiet=false
        if(!remote)return
        remote=false
        if(remoteProfile!==store.profile||!running||clock.paused)return
        setClock({phase:clock.phase,remainingSec:Math.max(0,Math.ceil((clock.end-Date.now())/1000)),paused:false,goal:clock.goal})
        win.notify("桌宠已离线，本地继续计时")
    }
    Timer{interval:500;repeat:true;running:hub.running&&!hub.clock.paused&&(!hub.remote||hub.remaining>0)
        onTriggered:{
            hub.stamp=Date.now()
            if(hub.remaining===0&&!hub.remote){
                let study=hub.clock.phase==="study"
                hub.setClock({phase:study?"choice":"select",remainingSec:0,paused:false,goal:hub.clock.goal,awaitingOutcome:study})
                if(!hub.quiet)win.notify(study?"专注时间到，请回顾本轮目标":"休息结束")
            }
        }
    }
    Timer{interval:30000;running:true;repeat:true;onTriggered:hub.refresh()}
    function refresh(){
        dataView=store.study()
        if(!dataView?.reminders)return
        if(reminder&&!dataView.reminders.some(e=>e.id===reminder.id))reminder=null
        for(let r of dataView.reminders){
            let signature=r.startAt+"-"+r.snoozedUntil
            if(notified[r.id]===signature||reminder)continue
            notified[r.id]=signature;reminder=r
            pet.event("schedule.reminder",{scheduleId:r.id,item:r})
            if(r.reminderMode==="strong"&&!quiet)win.alert(5000)
        }
    }
    function openTab(n){
        win.catalog=false;win.drawer=false;if(searchPane.visible)searchPane.close()
        if(!testing&&n===2){
            tab=2;reviewSubTab=0;refresh()
            if(typeof studyOverlay!=="undefined"&&studyOverlay)studyOverlay.open=true
            return
        }
        tab=n;refresh();open();scroll.contentItem.contentY=0
    }
    function mutate(name,args){
        const slot=["updateSchedule","addSchedule"].includes(name)?agenda:["addFlashcard","updateFlashcard"].includes(name)?flash:null
        if(slot?.token){
            const expected=slot.guard()
            if(name.startsWith("update"))expected.expectedStudy=slot.revision
            if(!store.learnChecked(name,args,expected))return false
            slot.end(true)
        }else if(!store.learn(name,args))return false
        refresh();return true
    }
    function localTime(value){return Qt.formatDateTime(new Date(value),"yyyy-MM-dd HH:mm")}
    onDeckChanged:{revealed=false;editId="";lastGrade=null;socraticPrompt="";if(recallInput)recallInput.clear()}
    onQuizChanged:{lastGrade=null;socraticPrompt="";if(recallInput)recallInput.clear()}
    onBlindModeChanged:{blindIndex=0;blindRevealed=false;lastGrade=null;if(blindInput)blindInput.clear()}
    onTabChanged:{scroll.contentItem.contentY=0;removeId="";if(tab===2){blindRev++;srcRev++}}
    Component.onCompleted:Qt.callLater(restore)
    Connections{
        target:store
        function onChanged(){if(hub.visible||pet.port){hub.refresh();hub.blindRev++;hub.srcRev++}}
        function onLibraryChanged(){hub.close();Qt.callLater(hub.restore)}
    }
    Connections{
        target:ai
        function onRecallGraded(res){
            hub.grading=false
            hub.lastGrade=res||null
            if(hub.reviewSubTab===2&&hub.activeQuizQ){
                const qid=hub.activeQuizQ.id
                const prev=(hub.quizStates||{})[qid]||{}
                const sc=Number(res?.score||0)
                hub.setQuizState(qid,Object.assign({},prev,{submitted:true,correct:sc>=60,score:sc,grade:res}))
            }
        }
        function onSocraticReady(prompt,srcPid){
            hub.socraticPending=false
            hub.socraticPrompt=prompt||""
            if(hub.reviewSubTab===2&&hub.activeQuizQ){
                const qid=hub.activeQuizQ.id
                const prev=(hub.quizStates||{})[qid]||{}
                hub.setQuizState(qid,Object.assign({},prev,{socratic:prompt||""}))
            }
        }
        function onQuizReady(quiz){
            hub.quizLoading=false
            hub.activeQuiz=quiz||null
            hub.quizIdx=0;hub.quizShowRef=false;hub.quizScores=[];hub.quizStates=({});hub.quizFinished=false
            hub.lastGrade=null;hub.socraticPrompt=""
        }
        function onAiFailed(msg){
            if(hub.grading){hub.grading=false;win.notify(msg||"批改失败")}
            if(hub.quizLoading){hub.quizLoading=false;win.notify(msg||"出题失败")}
            if(hub.socraticPending){hub.socraticPending=false;win.notify(msg||"追问失败")}
        }
    }
    Connections{
        target:pet
        function onChanged(){if(!pet.online)hub.disconnectTimer()}
        function onIncoming(type,d){
            if(type==="pomodoro.state"){
                replyWait.stop()
                hub.remote=true
                hub.remoteProfile=store.profile
                let phase=["study","rest","choice","select"].includes(d.phase)?d.phase:"idle"
                let caption=String(d.goal??hub.clock.goal??"").slice(0,100)
                hub.setClock({phase:phase,sessionId:String(d.sessionId||""),goal:caption,paused:!!d.paused,
                    remainingSec:Math.max(0,Math.round(Number(d.remainingSec)||0)),awaitingOutcome:!!d.awaitingOutcome,
                    outcome:["complete","almost"].includes(d.outcome)?d.outcome:""})
                goal.text=caption
            }
            if(type==="pomodoro.unavailable"){replyWait.stop();win.notify("桌宠未接受操作，请重试")}
            if(type==="kaguya.state")hub.quiet=d.effectiveMode==="quiet"||d.quietMode===true
            if(type==="kaguya.feed.snapshot")hub.feed=d
            if(win.free&&(type==="schedule.open"||type==="flashcard.openReview")){
                hub.wakeup(type,d)
            }
        }
    }
    component LabelText:Text{color:win.ink;font.pixelSize:13;textFormat:Text.PlainText;wrapMode:Text.Wrap;maximumLineCount:5;elide:Text.ElideRight}
    component Title:LabelText{font.pixelSize:15;font.bold:true}
    component Divider:Rectangle{width:parent.width;height:1;color:win.line}
    component Entry:TextField{
        color:win.ink;placeholderTextColor:win.muted;selectByMouse:true;implicitHeight:37;padding:9
        background:Rectangle{radius:7;color:win.tools;border.color:parent.activeFocus?win.accent:win.line}
    }
    contentItem:ColumnLayout{
        spacing:12
        RowLayout{
            Title{text:"学习伴侣";Layout.fillWidth:true;font.pixelSize:14}
            LabelText{text:pet.online?"辉夜在线":"本机";color:win.muted}
            Tool{objectName:"closeStudy";hint:"关闭学习伴侣";symbol:"close";tint:win.muted;onClicked:hub.close()}
        }
        Flow{
            Layout.fillWidth:true;spacing:4
            Repeater{model:["番茄钟","日程","闪卡","桌宠"]
                Tool{objectName:"studyTab"+index;hint:modelData;size:12;height:30;inset:6;Accessible.checked:hub.tab===index;text:modelData+(index===2&&hub.dataView.summary.totalDue?"  "+hub.dataView.summary.totalDue:"")
                    fill:hub.tab===index?Qt.alpha(win.link,.11):"transparent";tint:hub.tab===index?win.link:win.muted;onClicked:{
                        if(!testing&&index===2){
                            hub.tab=2;hub.reviewSubTab=0;hub.refresh();hub.close()
                            if(typeof studyOverlay!=="undefined"&&studyOverlay)studyOverlay.open=true
                        }else hub.tab=index
                    }}
            }
        }
        Rectangle{Layout.fillWidth:true;height:1;color:win.line}
        ScrollView{
            id:scroll;Layout.fillWidth:true;Layout.fillHeight:true;clip:true;contentWidth:availableWidth
            Column{
                width:scroll.availableWidth-8;spacing:14
                Column{
                    width:parent.width;visible:hub.tab===0;spacing:16
                    Rectangle{
                        radius:12; color:win.tools; border.color:win.writerLine
                        width:parent.width;height:138
                        Column{anchors.centerIn:parent;width:parent.width-24;spacing:7
                        LabelText{text:hub.clock.phase==="idle"?"待开始":hub.running?(hub.clock.paused?"已暂停":hub.clock.phase==="rest"?"休息中":"专注中"):"本轮结束";horizontalAlignment:Text.AlignHCenter;width:parent.width;color:win.muted}
                        Title{objectName:"timerDisplay";width:parent.width;horizontalAlignment:Text.AlignHCenter;font.family:"Cambria";font.pixelSize:44;font.weight:Font.Normal;font.bold:false;text:{
                        let s=hub.running?hub.remaining:0
                        return String(Math.floor(s/60)).padStart(2,"0")+":"+String(s%60).padStart(2,"0")
                        }}
                        LabelText{width:parent.width;text:hub.running?(hub.clock.goal||"本轮专注"):win.dataSet.title;horizontalAlignment:Text.AlignHCenter;color:win.muted;font.pixelSize:12;maximumLineCount:1}
                        }
                    }
                    Flow{
                        width:parent.width;spacing:8
                        Tool{objectName:"startFocus";visible:!hub.running&&!hub.awaiting;text:"开始专注";fill:win.dark?"#385e86":"#315f56";tint:"white";onClicked:hub.start(false,false)}
                        Tool{objectName:"pauseFocus";visible:hub.running;text:hub.clock.paused?"继续":"暂停";fill:win.hover;tint:win.accent;onClicked:hub.pause()}
                        Tool{visible:!hub.awaiting;text:"开始休息";onClicked:hub.start(true,false)}
                        Tool{objectName:"endFocus";visible:hub.running;text:"结束";onClicked:hub.finish("")}
                        Tool{visible:hub.running&&pet.online&&hub.remote;text:"重新计时";onClicked:hub.start(false,true)}
                        Tool{visible:hub.awaiting;text:"已完成";onClicked:hub.finish("complete")}
                        Tool{visible:hub.awaiting;text:"还差一点";onClicked:hub.finish("almost")}
                    }
                    LabelText{width:parent.width;color:win.muted
                        visible:!!hub.clock.outcome||(hub.remote&&hub.running&&!hub.remaining)
                        text:hub.clock.outcome?(hub.clock.outcome==="complete"?"本轮目标已完成":"本轮还差一点"):"等待辉夜结算"}
                    Divider{}
                    Flow{width:parent.width;visible:!hub.running;spacing:6
                        Repeater{model:[1,15,25,45]
                            Tool{text:modelData+" 分";size:12;width:57;fill:length.value===modelData?Qt.alpha(win.link,.12):win.soft;tint:length.value===modelData?win.link:win.ink;onClicked:length.value=modelData}
                        }
                    }
                    LabelText{text:"学习目标"}
                    Entry{id:goal;Accessible.name:"本轮目标";objectName:"studyGoal";width:parent.width;placeholderText:"例如，推导位置编码的旋转关系";maximumLength:100}
                    Flow{
                        width:parent.width;spacing:10
                        LabelText{text:"专注（分）";height:38;verticalAlignment:Text.AlignVCenter}
                        Stepper{id:length;from:1;to:180;value:25;editable:true;width:128}
                        LabelText{text:"休息（分）";height:38;verticalAlignment:Text.AlignVCenter}
                        Stepper{id:pauseLength;from:1;to:180;value:5;editable:true;width:128}
                    }
                    LabelText{width:parent.width;text:hub.remote?"跟随辉夜计时":"关闭面板后继续计时，目标与当前笔记库关联。";color:win.muted}
                }
                Column{
                    width:parent.width;visible:hub.tab===1;spacing:12
                    Entry{id:caption;onTextEdited:hub.saveScheduleDraft();Accessible.name:"日程标题";objectName:"scheduleTitle";width:parent.width;placeholderText:"日程标题"}
                    LabelText{width:parent.width;text:"开始时间与提前提醒（分钟）"}
                    RowLayout{width:parent.width
                        Entry{id:startAt;Layout.minimumWidth:108;font.pixelSize:12;onTextEdited:hub.saveScheduleDraft();Layout.fillWidth:true;text:hub.localTime(Date.now()+3600000);placeholderText:"yyyy-MM-dd HH:mm"}
                        Stepper{id:lead;onValueModified:hub.saveScheduleDraft();from:0;to:1440;value:15;editable:true;Layout.preferredWidth:100}
                    }
                    Flow{width:parent.width;spacing:6
                        Tick{id:strong;onToggled:hub.saveScheduleDraft();text:"强提醒"}
                        Tick{id:linked;onToggled:hub.saveScheduleDraft();text:"关联本文";checked:true}
                        Tool{objectName:"addSchedule";text:hub.scheduleId?"保存日程":"添加日程";enabled:!!caption.text.trim();fill:win.hover;tint:win.accent
                            onClicked:{
                                let when=Date.fromLocaleString(Qt.locale("en_GB"),startAt.text,"yyyy-MM-dd HH:mm")
                                if(isNaN(when.getTime())){win.notify("请填写有效的日期和时间");return}
                                let d={title:caption.text,startAt:when.toISOString(),leadMinutes:lead.value,reminderMode:strong.checked?"strong":"normal"}
                                if(linked.checked)d.link={kind:"document",documentId:win.dataSet.id,title:win.dataSet.title}
                                if(hub.scheduleId)d.link=linked.checked?(hub.priorLink||d.link):null
                                if(hub.mutate(hub.scheduleId?"updateSchedule":"addSchedule",hub.scheduleId?[hub.scheduleId,d]:[d])){
                                    caption.clear();hub.scheduleId=""
                                }
                            }}
                    }
                    Divider{}
                    Tool{visible:!!hub.scheduleId||!!agenda.token;text:"取消修改";onClicked:{agenda.end(true);hub.scheduleId="";caption.clear()}}
                    Repeater{id:events;model:hub.dataView.events
                        Column{width:parent.width;spacing:4
                            LabelText{width:parent.width;text:modelData.title;color:hub.focusId===modelData.id?win.accent:win.ink;font.strikeout:modelData.completed;font.bold:true}
                            LabelText{color:win.muted;width:parent.width;text:hub.localTime(modelData.startAt)+(modelData.snoozedUntil?"  ·  延后至 "+hub.localTime(modelData.snoozedUntil):"")}
                            Flow{width:parent.width
                                Tool{text:modelData.completed?"恢复":"完成";onClicked:hub.mutate("completeSchedule",[modelData.id,!modelData.completed])}
                                Tool{text:"延后 10 分钟";visible:!modelData.completed;onClicked:hub.mutate("snoozeSchedule",[modelData.id,10])}
                                Tool{text:"打开笔记";visible:!!modelData.link?.documentId;onClicked:{hub.close();store.select(modelData.link.documentId);win.updateView()}}
                                Tool{text:"编辑";onClicked:{
                                    agenda.end(false);hub.scheduleId=modelData.id;caption.text=modelData.title;startAt.text=hub.localTime(modelData.startAt)
                                    strong.checked=modelData.reminderMode==="strong";lead.value=modelData.leadMinutes
                                    hub.priorLink=modelData.link||null;linked.checked=!!modelData.link;scroll.contentItem.contentY=0;caption.forceActiveFocus()
                                }}
                                Tool{text:"删除";onClicked:hub.mutate("removeSchedule",[modelData.id])}
                            }
                            Divider{}
                        }
                    }
                    Title{visible:!!hub.feed;text:"来自辉夜 · 今日课表与待办"}
                    Repeater{model:hub.feed?[...(hub.feed.lessons||[]),...(hub.feed.tasks||[]),...(hub.feed.dailyTodos||[])]:[]
                        LabelText{width:parent.width;text:(modelData.title||"")+"    "+(modelData.startAt?
                            hub.localTime(modelData.startAt)+" – "+hub.localTime(modelData.endAt).slice(-5)+"  "+(modelData.location||""):
                            (modelData.date||"今日待办")+" "+(modelData.time||""));font.strikeout:!!(modelData.completed||modelData.completedAt)}
                    }
                }
                Column{
                    width:parent.width;visible:hub.tab===2;spacing:10
                    // 3-mode review bar + fullscreen expand button (SRS default keeps all smoke.exe flows identical)
                    RowLayout{
                        visible:!testing
                        width:parent.width;spacing:6
                        Rectangle{
                            Layout.fillWidth:true;height:28;radius:7;color:win.soft
                            RowLayout{
                                anchors.fill:parent;anchors.margins:2;spacing:2
                                Repeater{model:["闪卡 SRS","盲测","AI 抽考"]
                                    Tool{
                                        visible:index!==2||((ai.featureCatalog||[]).length>=0&&ai.isFeatureEnabled("recall_quiz"))
                                        Layout.fillWidth:true;Layout.fillHeight:true;size:11;inset:2;text:modelData
                                        fill:hub.reviewSubTab===index?win.surface:"transparent"
                                        tint:hub.reviewSubTab===index?OpMeta.accent(index===2?ai.injectionTier:1,win.dark):win.muted
                                        onClicked:{hub.reviewSubTab=index;if(index===1)hub.blindRev++;hub.lastGrade=null;hub.socraticPrompt=""}
                                    }
                                }
                            }
                        }
                        Tool{
                            objectName:"expandStudyFullscreen"
                            Layout.preferredHeight:28;size:11;inset:8
                            symbol:"expand";text:"全屏"
                            fill:win.soft;tint:win.accent
                            hint:"展开全屏沉浸复习与答题（Esc 收起）"
                            onClicked:if(typeof studyOverlay!=="undefined"&&studyOverlay)studyOverlay.open=true
                        }
                    }
                    // === Subtab 0: 闪卡 SRS ===
                    Column{
                        width:parent.width;visible:testing||hub.reviewSubTab===0;spacing:10
                        RowLayout{width:parent.width;spacing:6
                            LabelText{Layout.fillWidth:true;color:win.muted;text:"今日复习 "+(hub.dataView.summary.reviewedToday||0)+" 张    连续 "+(hub.dataView.summary.streakDays||0)+" 天"}
                            Tool{
                                visible:!testing&&((ai.featureCatalog||[]).length>=0&&ai.isFeatureEnabled("flashcards"))&&typeof editor!=="undefined"&&editor&&editor.pageOpen&&!!editor.pid
                                size:11;height:22;inset:7;text:"提炼当前碎片"
                                tint:OpMeta.accent(1,win.dark);fill:Qt.alpha(OpMeta.accent(1,win.dark),0.1)
                                enabled:!ai.busy
                                onClicked:{
                                    if(!ai.configured){win.openAiSettings();return}
                                    ai.proposeFlashcards(editor.pid,"",hub.deck,hub.dataView.decks[decks.currentIndex]?.title||"")
                                    aiSidebar.openTab(2)
                                }
                            }
                        }
                        RowLayout{width:parent.width
                            Picker{id:decks;Layout.minimumWidth:100;onActivated:if(flash.token)hub.saveFlashDraft();Layout.fillWidth:true;model:hub.dataView.decks;textRole:"title";displayText:currentText||"请先新建卡组"}
                            Tool{visible:!!hub.deck;size:12;inset:5;text:hub.removeId===hub.deck?"确认删除所有卡片":"删除卡组"
                                onClicked:{if(hub.removeId===hub.deck)hub.mutate("removeDeck",[hub.deck]);else hub.removeId=hub.deck}}
                        }
                        RowLayout{width:parent.width
                            Entry{id:deckName;Layout.minimumWidth:72;Accessible.name:"卡组名称";objectName:"deckName";Layout.fillWidth:true;placeholderText:"卡组名称"}
                            Tool{size:12;inset:5;text:"改名";enabled:!!hub.deck&&!!deckName.text.trim();onClicked:if(hub.mutate("updateDeck",[hub.deck,deckName.text]))deckName.clear()}
                            Tool{objectName:"addDeck";size:12;inset:5;text:"新建卡组";enabled:!!deckName.text.trim();onClicked:if(hub.mutate("addDeck",[deckName.text])){decks.currentIndex=hub.dataView.decks.findIndex(d=>d.title===deckName.text.trim());deckName.clear()}}
                        }
                        Divider{}
                        RowLayout{width:parent.width
                            Title{Layout.fillWidth:true;text:!hub.deck?"先创建卡组，再添加闪卡":hub.quiz?"到期复习":"当前卡组没有到期闪卡"}
                            Tool{
                                visible:!testing&&!!hub.currentCardSource
                                size:11;height:22;inset:6;text:"回原碎片 ↗";tint:win.link
                                onClicked:hub.jumpToFragment(hub.currentCardSource.docId,hub.currentCardSource.partId,hub.currentCardSource.sheet)
                            }
                        }
                        Content{width:parent.width;body:hub.quiz?.front||"";visible:!!hub.quiz}
                        LabelText{visible:!!hub.quiz?.hint;width:parent.width;text:hub.quiz?.hint||"";color:win.muted}
                        // Active recall input (Metis+)
                        Column{
                            visible:!testing&&!!hub.quiz&&((ai.featureCatalog||[]).length>=0&&ai.isFeatureEnabled("recall_quiz"))
                            width:parent.width;spacing:6
                            Entry{id:recallInput;width:parent.width;placeholderText:"主动提取：先写下你的回答，再由 Metis 批改…"}
                            Row{spacing:6
                                Tool{size:11;height:24;inset:9;text:hub.grading?"批改中…":"AI 批改"
                                    enabled:!hub.grading&&!ai.busy&&!!recallInput.text.trim()
                                    fill:OpMeta.accent(2,win.dark);tint:"#ffffff"
                                    onClicked:{
                                        if(!ai.configured){win.openAiSettings();return}
                                        hub.grading=true;hub.revealed=true
                                        ai.gradeRecallAnswer(hub.quiz.front,hub.quiz.back,recallInput.text,
                                            hub.currentCardSource?.partId||"",hub.currentCardSource?.sheet||"")
                                    }}
                                Tool{visible:!!hub.lastGrade&&((ai.featureCatalog||[]).length>=0&&ai.isFeatureEnabled("socratic_reasoner"));size:11;height:24;inset:8;text:hub.socraticPending?"追问中…":"苏格拉底反问"
                                    enabled:!hub.socraticPending&&!ai.busy
                                    tint:OpMeta.accent(3,win.dark);fill:Qt.alpha(OpMeta.accent(3,win.dark),0.12)
                                    onClicked:{
                                        hub.socraticPending=true
                                        ai.askSocraticFollowUp(hub.quiz.front,recallInput.text,hub.quiz.back,hub.currentCardSource?.partId||"")
                                    }}
                            }
                        }
                        // Structured AI grading feedback
                        Rectangle{
                            visible:!testing&&!!hub.lastGrade&&hub.reviewSubTab===0
                            width:parent.width;implicitHeight:gradeCol.implicitHeight+14;radius:8
                            color:win.tools;border.width:1;border.color:OpMeta.accent(2,win.dark)
                            Column{
                                id:gradeCol;x:10;y:7;width:parent.width-20;spacing:4
                                LabelText{width:parent.width;font.bold:true;font.pixelSize:12;color:OpMeta.accent(2,win.dark)
                                    text:"得分 "+(hub.lastGrade?.score??"--")+" · "+(hub.lastGrade?.verdict||"")}
                                LabelText{visible:!!(hub.lastGrade?.hits?.length);width:parent.width;font.pixelSize:11;color:win.dark?"#86efac":"#166534"
                                    text:"✓ "+(hub.lastGrade?.hits||[]).join("；")}
                                LabelText{visible:!!(hub.lastGrade?.misses?.length);width:parent.width;font.pixelSize:11;color:win.dark?"#fca5a5":"#b91c1c"
                                    text:"△ "+(hub.lastGrade?.misses||[]).join("；")}
                                LabelText{visible:!!hub.lastGrade?.correction;width:parent.width;font.pixelSize:11;color:win.ink
                                    text:"修正："+(hub.lastGrade?.correction||"")}
                                LabelText{visible:!!hub.socraticPrompt;width:parent.width;font.pixelSize:11;color:OpMeta.accent(3,win.dark)
                                    text:"？ "+hub.socraticPrompt}
                            }
                        }
                        Content{width:parent.width;body:hub.quiz?.back||"";visible:!!hub.quiz&&hub.revealed}
                        Tool{objectName:"revealQuiz";visible:!!hub.quiz&&!hub.revealed;text:"显示答案";tint:win.accent;fill:win.hover;onClicked:hub.revealed=true}
                        Flow{width:parent.width;visible:!!hub.quiz&&hub.revealed;spacing:5
                            Repeater{model:["重来","困难","良好","简单"]
                                Tool{objectName:"grade"+index;size:12;text:modelData
                                    property string rCode:["again","hard","good","easy"][index]
                                    property bool recommended:!testing&&hub.lastGrade&&hub.lastGrade.suggestedRating===rCode
                                    fill:recommended?Qt.alpha(OpMeta.accent(2,win.dark),0.18):"transparent"
                                    tint:recommended?OpMeta.accent(2,win.dark):win.ink
                                    onClicked:{if(hub.mutate("rateFlashcard",[hub.quiz.id,rCode])){hub.revealed=false;hub.lastGrade=null;hub.socraticPrompt=""}}}
                            }
                        }
                        Divider{}
                        Entry{id:front;onTextEdited:hub.saveFlashDraft();Accessible.name:"闪卡正面";objectName:"cardFront";width:parent.width;placeholderText:"正面，支持 Markdown 与 LaTeX"}
                        Entry{id:hintField;onTextEdited:hub.saveFlashDraft();width:parent.width;placeholderText:"提示"}
                        Entry{id:back;onTextEdited:hub.saveFlashDraft();Accessible.name:"闪卡答案";objectName:"cardBack";width:parent.width;placeholderText:"答案"}
                        Row{
                            Tool{objectName:"addFlash";enabled:!!hub.deck&&!!front.text.trim();text:hub.editId?"保存修改":"添加闪卡";fill:win.hover;tint:win.accent;onClicked:{
                                let d={deckId:hub.deck,front:front.text,hint:hintField.text,back:back.text}
                                if(hub.mutate(hub.editId?"updateFlashcard":"addFlashcard",hub.editId?[hub.editId,d]:[d])){front.clear();hintField.clear();back.clear();hub.editId=""}
                            }}
                            Tool{visible:!!hub.editId||!!flash.token;text:"取消编辑";onClicked:{flash.end(true);hub.editId="";front.clear();hintField.clear();back.clear()}}
                        }
                        Repeater{model:hub.dataView.cards.filter(c=>c.deckId===hub.deck)
                            RowLayout{width:parent.width
                                LabelText{Layout.fillWidth:true;text:modelData.front;maximumLineCount:2;elide:Text.ElideRight}
                                Tool{text:"编辑";onClicked:{flash.end(false);hub.editId=modelData.id;front.text=modelData.front;hintField.text=modelData.hint;back.text=modelData.back}}
                                Tool{text:"删除";onClicked:hub.mutate("removeFlashcard",[modelData.id])}
                            }
                        }
                    }

                    // === Subtab 1: 零 Token · Sheet 槽位盲测 & 图注点位遮挡盲测 ===
                    Column{
                        width:parent.width;visible:!testing&&hub.reviewSubTab===1;spacing:10
                        RowLayout{width:parent.width;spacing:6
                            Tool{size:11;height:24;inset:8;text:"Sheet 槽位 ("+hub.slotBlindItems.length+")"
                                fill:hub.blindMode===0?Qt.alpha(win.accent,0.14):win.soft
                                tint:hub.blindMode===0?win.accent:win.muted
                                onClicked:hub.blindMode=0}
                            Tool{size:11;height:24;inset:8;text:"图注遮挡 ("+hub.pinBlindItems.length+")"
                                fill:hub.blindMode===1?Qt.alpha(win.accent,0.14):win.soft
                                tint:hub.blindMode===1?win.accent:win.muted
                                onClicked:hub.blindMode=1}
                            Item{Layout.fillWidth:true}
                            Tick{text:"仅本文";checked:hub.blindCurrentDocOnly;onToggled:hub.blindCurrentDocOnly=checked}
                        }
                        LabelText{visible:!hub.activeBlindItem;width:parent.width;color:win.muted
                            text:hub.blindMode===0?"当前范围暂无带内容的 Sheet 槽位（零 Token 即可盲测）。":"当前范围暂无带坐标的图注点位，在图片右键打开图注添加点位后即可盲测。"}
                        Column{
                            visible:!!hub.activeBlindItem;width:parent.width;spacing:10
                            Rectangle{
                                width:parent.width;implicitHeight:blindCardCol.implicitHeight+18;radius:9
                                color:win.tools;border.width:1;border.color:win.line
                                Column{
                                    id:blindCardCol;x:12;y:9;width:parent.width-24;spacing:8
                                    RowLayout{width:parent.width;spacing:6
                                        Rectangle{height:18;radius:4;width:blindTag.implicitWidth+10;color:Qt.alpha(win.accent,0.12)
                                            Text{id:blindTag;anchors.centerIn:parent;font.pixelSize:10;font.bold:true;color:win.accent
                                                text:hub.blindMode===0?(hub.activeBlindItem?.sheet||""):("点位 #"+((hub.activeBlindItem?.targetPinIndex||0)+1))}}
                                        Title{Layout.fillWidth:true;font.pixelSize:14;text:hub.activeBlindItem?.title||""}
                                        LabelText{font.pixelSize:10;color:win.muted;text:((hub.blindIndex%Math.max(1,hub.activeBlindList.length))+1)+"/"+hub.activeBlindList.length}
                                    }
                                    LabelText{visible:hub.blindMode===0;width:parent.width;color:win.muted;font.pixelSize:12
                                        text:"请先凭记忆说出此碎片「"+(hub.activeBlindItem?.sheet||"")+"」槽位的核心要点："}
                                    // Image Occlusion canvas: hides pin text and pulses target dot
                                    Rectangle{
                                        visible:hub.blindMode===1&&!!hub.activeBlindItem?.asset
                                        width:parent.width;height:210;radius:7;color:win.dark?"#111":"#f4f5f2";clip:true
                                        Image{
                                            id:blindImg;anchors.fill:parent;anchors.margins:4;fillMode:Image.PreserveAspectFit
                                            source:(hub.blindMode===1&&hub.activeBlindItem?.asset)?store.asset(hub.activeBlindItem.asset):""
                                            Repeater{
                                                model:(hub.blindMode===1&&hub.activeBlindItem?.pins)?hub.activeBlindItem.pins:[]
                                                Rectangle{
                                                    readonly property bool isTarget:index===hub.activeBlindItem.targetPinIndex
                                                    readonly property real drawW:blindImg.paintedWidth
                                                    readonly property real drawH:blindImg.paintedHeight
                                                    readonly property real ox:(blindImg.width-drawW)/2
                                                    readonly property real oy:(blindImg.height-drawH)/2
                                                    x:ox+(Number(modelData.x)||0.5)*drawW-width/2
                                                    y:oy+(Number(modelData.y)||0.5)*drawH-height/2
                                                    width:isTarget?18:10;height:width;radius:width/2
                                                    color:isTarget?(hub.blindRevealed?"#16a34a":"#ef4444"):Qt.rgba(1,1,1,0.55)
                                                    border.width:2;border.color:"#ffffff"
                                                    SequentialAnimation on opacity{
                                                        running:isTarget&&!hub.blindRevealed&&!win.reduced
                                                        loops:Animation.Infinite
                                                        NumberAnimation{from:1.0;to:0.35;duration:520}
                                                        NumberAnimation{from:0.35;to:1.0;duration:520}
                                                    }
                                                }
                                            }
                                        }
                                    }
                                    Entry{id:blindInput;width:parent.width;placeholderText:"可选：写下你的回忆…"}
                                    Flow{width:parent.width;spacing:6
                                        Tool{size:11;height:25;inset:9;text:hub.blindRevealed?"收起答案":"揭晓答案";fill:win.hover;tint:win.accent;onClicked:hub.blindRevealed=!hub.blindRevealed}
                                        Tool{visible:((ai.featureCatalog||[]).length>=0&&ai.isFeatureEnabled("recall_quiz"));size:11;height:25;inset:9;text:hub.grading?"批改中…":"AI 批改"
                                            enabled:!hub.grading&&!ai.busy&&!!blindInput.text.trim()
                                            fill:OpMeta.accent(2,win.dark);tint:"#ffffff"
                                            onClicked:{
                                                if(!ai.configured){win.openAiSettings();return}
                                                hub.grading=true;hub.blindRevealed=true
                                                const q=hub.blindMode===0?(hub.activeBlindItem.title+" 的 "+hub.activeBlindItem.sheet):(hub.activeBlindItem.title+" 原理图标记点说明")
                                                ai.gradeRecallAnswer(q,hub.activeBlindItem.answer,blindInput.text,hub.activeBlindItem.partId,hub.blindMode===0?hub.activeBlindItem.sheet:"")
                                            }}
                                        Tool{size:11;height:25;inset:8;text:"转为闪卡";tint:win.link;onClicked:hub.convertBlindToFlashcard()}
                                        Tool{size:11;height:25;inset:8;text:"原碎片 ↗";tint:win.muted;onClicked:hub.jumpToFragment(hub.activeBlindItem.docId,hub.activeBlindItem.partId,hub.blindMode===0?hub.activeBlindItem.sheet:"")}
                                    }
                                    Rectangle{
                                        visible:hub.blindRevealed;width:parent.width;implicitHeight:blindAns.implicitHeight+12;radius:6
                                        color:win.dark?"#14201b":"#f0f7f4";border.width:1;border.color:Qt.alpha(win.accent,0.35)
                                        Content{id:blindAns;x:8;y:6;width:parent.width-16;body:hub.activeBlindItem?.answer||""}
                                    }
                                    Rectangle{
                                        visible:!!hub.lastGrade&&hub.reviewSubTab===1
                                        width:parent.width;implicitHeight:bgCol.implicitHeight+12;radius:6
                                        color:win.surface;border.width:1;border.color:OpMeta.accent(2,win.dark)
                                        Column{id:bgCol;x:8;y:6;width:parent.width-16;spacing:3
                                            LabelText{width:parent.width;font.bold:true;font.pixelSize:11;color:OpMeta.accent(2,win.dark);text:"得分 "+(hub.lastGrade?.score??"--")+" · "+(hub.lastGrade?.verdict||"")}
                                            LabelText{visible:!!(hub.lastGrade?.misses?.length);width:parent.width;font.pixelSize:11;color:win.dark?"#fca5a5":"#b91c1c";text:"漏项："+(hub.lastGrade?.misses||[]).join("；")}
                                        }
                                    }
                                }
                            }
                            RowLayout{width:parent.width
                                Tool{size:11;height:26;inset:10;text:"← 上一题";onClicked:{hub.blindIndex=Math.max(0,hub.blindIndex-1);hub.blindRevealed=false;hub.lastGrade=null;blindInput.clear()}}
                                Item{Layout.fillWidth:true}
                                Tool{size:11;height:26;inset:10;text:"下一题 →";fill:win.hover;tint:win.accent;onClicked:{hub.blindIndex++;hub.blindRevealed=false;hub.lastGrade=null;blindInput.clear()}}
                            }
                        }
                    }

                    // === Subtab 2: AI 分级抽考（Metis / Athena / Nyx） ===
                    Column{
                        width:parent.width;visible:!testing&&hub.reviewSubTab===2;spacing:10
                        RowLayout{width:parent.width;spacing:8
                            OperatorEmblem{Layout.preferredWidth:18;Layout.preferredHeight:18;size:18;tier:ai.injectionTier;strokeColor:OpMeta.accent(ai.injectionTier,win.dark)}
                            LabelText{Layout.fillWidth:true;font.pixelSize:12;color:win.muted
                                text:"当前："+OpMeta.info(ai.injectionTier).name+"（"+OpMeta.info(ai.injectionTier).levelTag+"）"}
                            Tool{size:11;height:22;inset:7;symbol:"expand";text:"全屏答题";tint:win.accent
                                onClicked:if(typeof studyOverlay!=="undefined"&&studyOverlay)studyOverlay.open=true}
                        }
                        // Question format selector pills
                        Flow{width:parent.width;spacing:5
                            Repeater{
                                model:[{id:"mixed",label:"综合混排"},{id:"objective",label:"判断+选择"},{id:"deep",label:"填空+简答"}]
                                Tool{size:11;height:23;inset:8;text:modelData.label
                                    fill:hub.quizFormatPref===modelData.id?Qt.alpha(OpMeta.accent(ai.injectionTier,win.dark),0.15):win.soft
                                    tint:hub.quizFormatPref===modelData.id?OpMeta.accent(ai.injectionTier,win.dark):win.muted
                                    onClicked:hub.quizFormatPref=modelData.id}
                            }
                        }
                        Flow{width:parent.width;spacing:6
                            readonly property bool canQuiz: (ai.featureCatalog||[]).length>=0 && ai.isFeatureEnabled("recall_quiz")
                            readonly property bool canHighQuiz: (ai.featureCatalog||[]).length>=0 && ai.isFeatureEnabled("socratic_reasoner")
                            Tool{visible:parent.canQuiz;size:11;height:26;inset:9;steady:true;text:"槽位主动提取"
                                enabled:!hub.quizLoading&&!ai.busy&&parent.canQuiz
                                fill:parent.canQuiz?Qt.alpha(OpMeta.accent(2,win.dark),0.14):win.soft
                                tint:parent.canQuiz?OpMeta.accent(2,win.dark):win.muted
                                onClicked:{
                                    if(!ai.configured){win.openAiSettings();return}
                                    hub.quizLoading=true
                                    const pid=(typeof editor!=="undefined"&&editor&&editor.pageOpen)?editor.pid:""
                                    ai.generateStudyQuiz("slot",pid,win.dataSet.id,4,hub.quizFormatPref)
                                }}
                            Tool{visible:parent.canHighQuiz;size:11;height:26;inset:9;steady:true;text:"双链交错辨析"
                                enabled:!hub.quizLoading&&!ai.busy&&parent.canHighQuiz
                                fill:parent.canHighQuiz?Qt.alpha(OpMeta.accent(3,win.dark),0.14):win.soft
                                tint:parent.canHighQuiz?OpMeta.accent(3,win.dark):win.muted
                                hint:"需 Athena（Lv.3）或授权窗口手动开启"
                                onClicked:{
                                    if(!ai.configured){win.openAiSettings();return}
                                    hub.quizLoading=true
                                    const pid=(typeof editor!=="undefined"&&editor&&editor.pageOpen)?editor.pid:""
                                    ai.generateStudyQuiz("interleave",pid,win.dataSet.id,4,hub.quizFormatPref)
                                }}
                            Tool{visible:parent.canHighQuiz;size:11;height:26;inset:9;steady:true;text:"综合模拟卷"
                                enabled:!hub.quizLoading&&!ai.busy&&parent.canHighQuiz
                                fill:parent.canHighQuiz?Qt.alpha(OpMeta.accent(4,win.dark),0.16):win.soft
                                tint:parent.canHighQuiz?OpMeta.accent(4,win.dark):win.muted
                                hint:"需 Athena/Nyx 或授权窗口手动开启"
                                onClicked:{
                                    if(!ai.configured){win.openAiSettings();return}
                                    hub.quizLoading=true
                                    ai.generateStudyQuiz("exam","",win.dataSet.id,6,hub.quizFormatPref)
                                }}
                        }
                        LabelText{visible:hub.quizLoading;width:parent.width;color:win.accent;text:"正在依据你的笔记与双链图谱出题…"}
                        LabelText{visible:!hub.activeQuiz&&!hub.quizLoading;width:parent.width;color:win.muted;font.pixelSize:12
                            text:!((ai.featureCatalog||[]).length>=0&&ai.isFeatureEnabled("recall_quiz"))?"请切换至 Metis（Lv.2）或在 AI 授权窗口启用「抽考出题」。":"选择上方模式出题，点击「全屏答题」可获得沉浸大屏体验。"}
                        QuizQuestionView{
                            visible:!!hub.activeQuiz&&!hub.quizFinished&&!!hub.activeQuizQ
                            width:parent.width
                            fullscreen:false
                            question:hub.activeQuizQ||({})
                            index:hub.quizIdx
                            total:(hub.activeQuiz?.questions||[]).length
                            tier:hub.activeQuiz?.tier||ai.injectionTier
                            savedState:hub.activeQuizQ?((hub.quizStates||{})[hub.activeQuizQ.id]||({})):({})
                            grading:hub.grading
                            socraticPending:hub.socraticPending
                            onAnswerStateChanged:nextSt=>{if(hub.activeQuizQ)hub.setQuizState(hub.activeQuizQ.id,nextSt)}
                            onRequestGrade:ans=>{
                                if(!hub.activeQuizQ)return
                                hub.grading=true
                                ai.gradeRecallAnswer(hub.activeQuizQ.prompt,hub.activeQuizQ.referenceAnswer,ans,
                                    hub.activeQuizQ.sourcePartId||"",hub.activeQuizQ.sourceSheet||"")
                            }
                            onRequestSocratic:ans=>{
                                if(!hub.activeQuizQ)return
                                hub.socraticPending=true
                                ai.askSocraticFollowUp(hub.activeQuizQ.prompt,ans,hub.activeQuizQ.referenceAnswer,
                                    hub.activeQuizQ.sourcePartId||"")
                            }
                            onRequestFlashcard:q=>hub.saveQuizQuestionAsFlashcard(q)
                            onJumpSource:(pid,sh)=>hub.jumpToFragment(win.dataSet.id,pid,sh)
                            onNextClicked:{
                                const n=(hub.activeQuiz?.questions||[]).length
                                if(hub.quizIdx+1<n)hub.quizIdx++
                                else hub.quizFinished=true
                            }
                        }
                        Rectangle{
                            visible:!!hub.activeQuiz&&hub.quizFinished
                            width:parent.width;implicitHeight:sbSumCol.implicitHeight+16;radius:8
                            color:win.tools;border.width:1;border.color:OpMeta.accent(ai.injectionTier,win.dark)
                            Column{
                                id:sbSumCol;x:10;y:8;width:parent.width-20;spacing:6
                                readonly property var st:hub.quizStats()
                                LabelText{width:parent.width;font.bold:true;color:OpMeta.accent(ai.injectionTier,win.dark)
                                    text:"结算："+sbSumCol.st.avgScore+" 分（达标 "+sbSumCol.st.passed+"/"+sbSumCol.st.total+"）"}
                                Flow{width:parent.width;spacing:6
                                    Tool{visible:sbSumCol.st.wrongCount>0;size:11;height:24;inset:8;text:"错题存为闪卡提案"
                                        fill:OpMeta.accent(1,win.dark);tint:"#ffffff";onClicked:hub.saveWrongQuizQuestionsAsFlashcards()}
                                    Tool{size:11;height:24;inset:8;text:"全屏查看详情";tint:win.accent
                                        onClicked:if(typeof studyOverlay!=="undefined"&&studyOverlay)studyOverlay.open=true}
                                    Tool{size:11;height:24;inset:8;text:"再出一套";tint:win.muted
                                        onClicked:{hub.activeQuiz=null;hub.quizFinished=false;hub.quizStates=({})}}
                                }
                            }
                        }
                    }
                }
                Column{
                    width:parent.width;visible:hub.tab===3;spacing:12
                    Title{text:"Kaguya"}
                    LabelText{width:parent.width;text:"仅监听本机。允许配对后会共享当前日程、学习统计和文档标题，切换笔记库会停止联动。便携版的发现文件与离线快照位于下方独立目录。"}
                    Entry{width:parent.width;readOnly:true;text:pet.directory;selectByMouse:true}
                    Tool{text:pet.port?"停止联动  ·  "+pet.port:"开启联动";fill:win.hover;tint:win.accent;onClicked:pet.enable(!pet.port)}
                    Tick{text:"允许闪卡抽查与离线样例";checked:pet.share;onCheckedChanged:if(visible&&hub.opened&&checked!==pet.share)pet.share=checked}
                    LabelText{width:parent.width;visible:!!pet.request;text:"申请配对  "+pet.request}
                    Row{visible:!!pet.request
                        Tool{text:"允许配对";onClicked:pet.pair(true)}
                        Tool{text:"拒绝";onClicked:pet.pair(false)}
                    }
                    Repeater{model:pet.clients
                        RowLayout{width:parent.width
                            LabelText{Layout.fillWidth:true;text:modelData}
                            Tool{text:"撤权";onClicked:pet.revoke(modelData)}
                        }
                    }
                }
            }
        }
    }
}
