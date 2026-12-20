import QtQuick
import QtQuick.Controls
import QtQuick.Layouts
import QtCore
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
    property bool revealed:false
    property string deck:dataView.decks[decks.currentIndex]?.id||""
    readonly property var quiz:dataView.due.find(c=>c.deckId===deck)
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
        try{clock=JSON.parse(local.saved)}catch(e){clock={phase:"idle",remainingSec:0,paused:false,goal:""}}
        if(clock?.goal)goal.text=clock.goal
        refresh()
    }
    function setClock(c){
        stamp=Date.now()
        clock=Object.assign({},c,{end:stamp+c.remainingSec*1000})
        if(!testing)local.saved=remote||clock.phase==="idle"?"":JSON.stringify(clock)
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
    function openTab(n){win.catalog=false;win.drawer=false;if(searchPane.visible)searchPane.close();tab=n;refresh();open();scroll.contentItem.contentY=0}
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
    onDeckChanged:{revealed=false;editId=""}
    onTabChanged:{scroll.contentItem.contentY=0;removeId=""}
    Component.onCompleted:Qt.callLater(restore)
    Connections{
        target:store
        function onChanged(){if(hub.visible||pet.port)hub.refresh()}
        function onLibraryChanged(){hub.close();Qt.callLater(hub.restore)}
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
                    fill:hub.tab===index?Qt.alpha(win.link,.11):"transparent";tint:hub.tab===index?win.link:win.muted;onClicked:hub.tab=index}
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
                    LabelText{color:win.muted;width:parent.width;text:"今日复习 "+(hub.dataView.summary.reviewedToday||0)+" 张    连续 "+(hub.dataView.summary.streakDays||0)+" 天"}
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
                    Title{text:!hub.deck?"先创建卡组，再添加闪卡":hub.quiz?"到期复习":"当前卡组没有到期闪卡"}
                    Content{width:parent.width;body:hub.quiz?.front||"";visible:!!hub.quiz}
                    LabelText{visible:!!hub.quiz?.hint;width:parent.width;text:hub.quiz?.hint||"";color:win.muted}
                    Content{width:parent.width;body:hub.quiz?.back||"";visible:!!hub.quiz&&hub.revealed}
                    Tool{objectName:"revealQuiz";visible:!!hub.quiz&&!hub.revealed;text:"显示答案";tint:win.accent;fill:win.hover;onClicked:hub.revealed=true}
                    Flow{width:parent.width;visible:!!hub.quiz&&hub.revealed
                        Repeater{model:["重来","困难","良好","简单"]
                            Tool{objectName:"grade"+index;size:12;text:modelData;onClicked:{if(hub.mutate("rateFlashcard",[hub.quiz.id,["again","hard","good","easy"][index]]))hub.revealed=false}}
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
