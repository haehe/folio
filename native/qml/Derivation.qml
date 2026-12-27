import QtQuick
import QtQuick.Controls
import QtQuick.Layouts
import QtCore
Popup{
    id:proof;objectName:"proof"
    readonly property bool inWriter:editor.docked&&writer.visible&&writer.width>=425&&sheet.height>=560
    parent:inWriter?sheet:win.contentItem
    x:Math.round((parent.width-width)/2);y:Math.round((parent.height-height)/2)
    modal:true;focus:true;closePolicy:Popup.NoAutoClose
    width:inWriter?parent.width:Math.min(908,parent.width-8)
    height:inWriter?parent.height:Math.min(steps.length>2?730:626,win.height-20)
    padding:width<530?12:22
    background:Paper{lift:!proof.inWriter}
    property var steps:[]
    property int rootIndex:0
    property int count:0
    property int active:0
    property string mode:"one-sided"
    property int first:-1
    property int last:-1
    readonly property int lo:Math.min(first,last)
    readonly property int hi:Math.max(first,last)
    property bool changing:false
    property var past:[]
    property var future:[]
    property string initial:""
    DraftSlot{id:proofSlot;mode:"proof"}
    function checkpoint(){
        if(!visible||!proofSlot.supported||!steps.length)return
        if(snapshot()===initial){proofSlot.end(true);return}
        let lines=steps.map((v,i)=>(i?"  - ":"")+author.run("writeStep",[v]))
        proofSlot.keep({title:editor.pageOpen?editor.titleField.text:"公式推导",body:lines.join("\n"),marks:[{line:0,mode:mode}]})
    }
    onStepsChanged:checkpoint()
    onModeChanged:checkpoint()
    onClosed:proofSlot.end(true)
    property bool discard:false
    property bool aiBusy:false
    property var aiResult:null
    property var drag:null
    property var hoverSpot:null
    property point pointer:Qt.point(0,0)
    property var result:null
    property string diagnostics:""
    property string feedback:""
    property string panel:""
    property var parsed:null
    property var factors:[]
    readonly property var tokens:steps[active]?.tokens||[]
    readonly property string selected:lo<0?source.text:tokens.slice(lo,hi+1).map(t=>t.raw).join(" ")
    property var config:author.run("config",[])
    Settings{id:preferences;category:store.profile+"/derivation";property string json:""}
    readonly property bool configuring:settings.visible
    function configure(){
        try{
            const raw=testing?"":store.vaultState("derivation-json","")
            if(raw)config=author.run("sanitizeConfig",[JSON.parse(raw)])
        }catch(e){}
        settings.start()
    }
    function begin(i,rows,style,autoChild){
        try{
            const raw=testing?"":store.vaultState("derivation-json","")
            if(raw)config=author.run("sanitizeConfig",[JSON.parse(raw)])
        }catch(e){}
        let list=JSON.parse(JSON.stringify(rows))
        if(autoChild&&list.length===2&&!list[1].data.latex)
            list[1].data.latex=author.run("buildContinuationLatex",[list[0].data.latex])
        rootIndex=i;count=rows.length;mode=style;past=[];future=[];discard=false
        drag=null;hoverSpot=null;aiBusy=false;aiResult=null;steps=list.map(enrich)
        open();choose(autoChild?1:0,true);initial=snapshot()
    }
    function enrich(s){
        s.tokens=author.run("chips",[s.data.latex])||[]
        return s
    }
    function snapshot(){return JSON.stringify([steps.map(s=>({row:s.row,data:s.data,frame:s.frame})),mode])}
    function remember(){
        past=past.slice(-59).concat([{state:snapshot(),at:active}]);future=[];discard=false
    }
    function undo(redo){
        let stack=redo?future:past
        if(!stack.length)return
        let prev=stack.pop(),pair=JSON.parse(prev.state)
        let next={state:snapshot(),at:active}
        if(redo){past=past.concat([next]);future=future.slice()}else{future=future.concat([next]);past=past.slice()}
        mode=pair[1];steps=pair[0].map(enrich);choose(prev.at,true)
    }
    function edit(data,i){
        remember()
        let list=steps.slice()
        list[i]=enrich({data:data,row:list[i].row,frame:list[i].frame})
        steps=list;first=-1;last=-1;panel="";result=null;feedback="";diagnostics=""
        validate.restart()
    }
    function choose(i,focusText){
        stage.forceActiveFocus();active=Math.max(0,Math.min(steps.length-1,i))
        let d=steps[active].data
        changing=true;source.text=d.latex;note.text=d.note||"";changing=false
        assist.reset();first=-1;last=-1;panel="";result=null;diagnostics="";feedback=""
        if(focusText){source.forceActiveFocus();source.cursorPosition=source.length}
        else stage.forceActiveFocus()
        validate.restart()
        Qt.callLater(reveal)
    }
    function reveal(){
        let target=lines.itemAt(active)
        if(target)scroll.contentY=Math.max(0,Math.min(scroll.contentHeight-scroll.height,Math.min(target.y,Math.max(scroll.contentY,target.y+target.height-scroll.height))))
    }
    function updateText(){
        if(!steps.length||changing)return
        edit({latex:source.text,note:note.text,done:!!steps[active].data.done},active)
    }
    function change(value,i){
        if(typeof value!=="string"||!value.trim()||value===steps[i].data.latex){feedback="没有可应用的变换，保留原式";return}
        if(author.run("validate",[value])){feedback="变换后的公式有语法错误，保留原式";return}
        edit(Object.assign({},steps[i].data,{latex:value}),i);choose(i,false)
    }
    function check(){
        if(active<1){feedback="从第二行开始与上一步核对";return null}
        let answer=author.run("checkDerivationEquivalence",[steps[active-1].data.latex,source.text,mode])
        return answer?Object.assign({at:active},answer):null
    }
    function append(reuse){
        if(!source.text.trim()){source.forceActiveFocus();return}
        let answer=active>0?check():null
        if(!reuse&&mode==="one-sided"&&active>0&&author.run("isUnmodifiedContinuation",[source.text,steps[active-1].data.latex])){
            stage.forceActiveFocus();result=answer;return
        }
        remember()
        let list=steps.slice(),latex=reuse||mode==="one-sided"?author.run("buildContinuationLatex",[source.text]):""
        list.splice(active+1,0,enrich({data:{latex:latex}}))
        steps=list;choose(active+1,true);result=answer
    }
    function removeLine(){
        if(steps.length<=1)return
        remember();let list=steps.slice();list.splice(active,1);steps=list;choose(active-1,true)
    }
    function accept(){
        Qt.inputMethod.commit()
        let list=steps.slice()
        while(list.length>1&&!list[list.length-1].data.latex.trim()&&!list[list.length-1].data.note)list.pop()
        for(let i=0;i<list.length;i++){
            if(!list[i].data.latex.trim()||list[i].data.latex.includes("$$")){
                choose(i,true);feedback="请输入公式本身，无需加 $$";return
            }
        }
        close();tree.writeDerivation(rootIndex,count,list,mode)
        return true
    }
    function cancel(){
        if(panel){panel="";stage.forceActiveFocus();return}
        if(!discard&&initial!==snapshot()){discard=true;return}
        close();tree.focusAt(rootIndex)
    }
    function selectChip(i,index,extend){
        if(active!==i)choose(i,false)
        if(!extend||first<0)first=index
        last=index;panel="";stage.forceActiveFocus()
    }
    function action(op,arg){
        let s=source.text,v=selected,range=lo>=0
        let idx=range?lo:0,end=range?hi:tokens.length-1
        let out=null,sub=null
        let guard=({simplify:"canSimplifyOrCancel",cancel:"canSimplifyOrCancel",factor:"canFactorOut",expand:"canExpandParens"})[op]
        if(guard){
            let answer=author.run(guard,[v])
            if(!answer?.ok){feedback=answer?.reason||"无法解析所选项";return}
        }
        if(op==="slots"){
            let structure=author.run("parseComplexSlots",[v])
            parsed=structure?.slots?.length?structure:{kind:"plain",slots:[{key:"term",label:"所选项",value:v}]}
            panel="slots";win.afterPage(()=>{if(!visible||panel!=="slots")return;let field=slotFields.itemAt(0);if(field)field.edit()});return
        }
        if(op==="factor"||op==="cancel"){
            panel=op;let hints=op==="cancel"?author.run("suggestCancelFactors",[v]):null
            factors=hints?.options||[];factor.text=hints?.defaultFactor||"";factor.forceActiveFocus();factor.selectAll();return
        }
        if(op==="pack")out=author.run("wrapRangeInParens",[s,idx,end])
        else if(op==="merge")sub=author.run("mergeTokenRange",[tokens,idx,end])
        else if(op==="delete")out=author.run("deleteTokenRange",[s,idx,end])
        else if(op==="replace")out=author.run("replaceOperatorAt",[s,idx,arg])
        else if(op==="binary")out=author.run("applyBinaryOpAfterTerm",[s,end,arg])
        else if(op==="template")out=author.run("applyOperatorTemplate",[s,idx,end,arg])
        else if(op==="split")sub=author.run("unwrapWrapperTerm",[v])||author.run("splitTermToken",[v])?.join(" ")
        else if(op==="expand")out=range?author.run("expandSelectedInLatex",[s,idx,end]):author.run("expandParensLatex",[s])
        else if(op==="simplify")sub=author.run("simplifyOrCancelLatex",[v])
        else if(op==="take")sub=author.run("factorOutLatex",[v,arg])
        else if(op==="reduce")sub=author.run("cancelFactorInFractionLatex",arg?[v,arg]:[v])
        else if(op==="rebuild"){
            let values={}
            for(let i=0;i<slotFields.count;i++)values[parsed.slots[i].key]=slotFields.itemAt(i).value
            sub=parsed.kind==="plain"?values.term:author.run("rebuildComplexSlots",[parsed,values])
        }
        if(sub)out=range?author.run("replaceTokenRange",[s,lo,hi,sub]):sub
        change(out,active)
    }
    function handle(e){
        let k=e.key,ctrl=e.modifiers&Qt.ControlModifier,shift=e.modifiers&Qt.ShiftModifier
        if(ctrl&&(k===Qt.Key_Z||k===Qt.Key_Y)){undo(k===Qt.Key_Y||!!shift);return true}
        if(k===Qt.Key_Return||k===Qt.Key_Enter){append(!!ctrl);return true}
        if(k===Qt.Key_Down||k===Qt.Key_Up){choose(active+(k===Qt.Key_Down?1:-1),true);return true}
        if(e.modifiers&Qt.AltModifier){
            if(k===Qt.Key_F)action("factor")
            else if(k===Qt.Key_E)action("expand")
            else if(k===Qt.Key_S)action("simplify")
            else return false
            return true
        }
        if(ctrl)return false
        let code=(k>=Qt.Key_F1&&k<=Qt.Key_F12?"F"+(k-Qt.Key_F1+1):e.text).toLowerCase(),keys=config.keys
        if(code===keys.edit.toLowerCase()){source.forceActiveFocus();source.selectAll();return true}
        if(!stage.activeFocus)return false
        if(k===Qt.Key_Left||k===Qt.Key_Right){
            let next=author.run("stepTermSelection",[tokens,first,last,k===Qt.Key_Left?-1:1,!!shift])
            if(next){first=next.anchor;last=next.focus}
        }else if(code===keys.pack.toLowerCase())action("pack")
        else if(code===keys.split.toLowerCase())action("split")
        else if(code===keys.popover.toLowerCase())panel="operators"
        else if(k===Qt.Key_Delete&&lo>=0)action("delete")
        else return false
        return true
    }
    function hit(item,x,y){
        let p=item.mapToItem(scroll.contentItem,x,y),node=scroll.contentItem
        while(node){
            if(node.spot){
                let pt=scroll.contentItem.mapToItem(node,p.x,p.y),b=node.spot,right=pt.x>node.width/2?1:0
                return Object.assign({},b,{slot:b.index+right,sub:b.sub+right,right:right})
            }
            let local=scroll.contentItem.mapToItem(node,p.x,p.y)
            node=node.childAt(local.x,local.y)
        }
        return null
    }
    function drop(item,x,y){
        let a=drag,b=hit(item,x,y)
        drag=null;hoverSpot=null
        if(!a||!b)return
        let l=steps[a.row].data.latex,r=steps[b.row].data.latex
        change(author.run("dropTerm",[l,a,r,b,a.row!==b.row||a.copy]),b.row)
    }
    Paper{
        visible:!!proof.drag;enabled:false;z:20;radius:7;lift:true
        x:Math.max(0,Math.min(proof.availableWidth-width,proof.pointer.x+10))
        y:Math.max(0,Math.min(proof.availableHeight-height,proof.pointer.y-height-10))
        width:ghost.width+20;height:42
        Text{
            id:ghost;anchors.centerIn:parent;color:win.accent;font.pixelSize:14
            textFormat:Text.PlainText;elide:Text.ElideRight;width:Math.min(implicitWidth,220)
            text:proof.drag?(proof.drag.copy||proof.hoverSpot&&proof.hoverSpot.row!==proof.drag.row?"复制   ":"移动   ")+proof.drag.raw:""
        }
    }
    Connections{
        target:ai
        function onFormulaAssistReady(res){
            if(!proof.visible)return
            proof.aiBusy=false
            proof.aiResult=res
            proofAiSweep.pulse()
        }
        function onAiFailed(msg){
            if(!proof.visible||!proof.aiBusy)return
            proof.aiBusy=false
            proof.feedback=msg||"AI 推导辅助失败"
        }
    }
    function runAiAssist(kind){
        if(!ai.configured){win.openAiSettings();return}
        if(proof.aiBusy||!proof.steps.length)return
        proof.aiBusy=true
        proof.aiResult=null
        const lxs=proof.steps.map(s=>String(s.data.latex||""))
        const nts=proof.steps.map(s=>String(s.data.note||""))
        const title=(typeof editor!=="undefined"&&editor&&editor.pageOpen&&editor.titleField)?editor.titleField.text:""
        const body=(typeof writing!=="undefined"&&writing&&writing.body)?String(writing.body):""
        ai.assistFormulaDerivation(kind,lxs,nts,proof.active,proof.mode,title,body)
    }
    function applyAiStep(){
        if(!proof.aiResult||!proof.aiResult.nextLatex)return
        proof.remember()
        const ins=Math.min(proof.steps.length,proof.active+1)
        const list=proof.steps.slice()
        list.splice(ins,0,proof.enrich({data:{latex:String(proof.aiResult.nextLatex),note:String(proof.aiResult.note||""),done:false},row:-1,frame:null}))
        proof.steps=list
        proof.choose(ins,false)
        proof.aiResult=null
        proofAiSweep.pulse()
    }
    Timer{id:validate;interval:190;onTriggered:if(proof.visible)proof.diagnostics=author.run("validate",[source.text])||""}
    Shortcut{sequence:"Ctrl+S";enabled:proof.visible&&!settings.visible;onActivated:if(proof.accept())writer.saveRequested()}
    Shortcut{sequence:"Escape";enabled:proof.visible&&!settings.visible&&!assist.visible&&!source.inputMethodComposing&&!note.inputMethodComposing;onActivated:proof.cancel()}
    ColumnLayout{
        id:stage;anchors.fill:parent;spacing:8
        Keys.onPressed:e=>{if(stage.activeFocus)e.accepted=proof.handle(e)}
        RowLayout{
            Layout.fillWidth:true
            Text{text:"自由推导";font.pixelSize:18;font.bold:true;color:win.ink}
            Item{Layout.fillWidth:true}
            Tool{objectName:"sides";text:proof.mode==="one-sided"?"单边续推":"双边等式";tint:win.accent
                onClicked:{proof.remember();proof.mode=proof.mode==="one-sided"?"two-sided":"one-sided";proof.result=null}}
            Tool{objectName:"proofSettings";text:"设置";onClicked:settings.start()}
        }
        Item{
            Layout.fillWidth:true;Layout.fillHeight:true;Layout.minimumHeight:60
            Flickable{
                id:scroll;anchors.fill:parent;clip:true
                contentHeight:sheet.height;contentWidth:Math.max(width,sheet.implicitWidth)
                boundsBehavior:Flickable.StopAtBounds;ScrollBar.vertical:ScrollBar{}
                ScrollBar.horizontal:ScrollBar{}
            Column{
                id:sheet;spacing:6
                Repeater{
                    id:lines;model:proof.steps
                    Rectangle{
                        id:step;property int num:index
                        property var spot:modelData.tokens.length?null:({row:index,index:0,part:"",sub:0})
                        property var value:modelData.data
                        width:Math.max(scroll.width-12,strip.implicitWidth+66);height:stack.height+18
                        color:proof.active===index?win.tools:"transparent";radius:8
                        MouseArea{anchors.fill:parent;onClicked:proof.choose(step.num,true)}
                        Text{x:10;y:17;text:step.value.done?"∎":String(step.num+1);color:win.muted;font.pixelSize:14}
                        Column{
                            id:stack;x:42;y:9;spacing:6
                            Row{
                                id:strip;spacing:4
                                Repeater{
                                    model:modelData.tokens
                                    Column{
                                        id:part
                                        property var token:modelData
                                        spacing:3
                                        Chip{
                                            spot:({row:step.num,index:part.token.i,part:"",sub:0,raw:part.token.raw})
                                            operation:part.token.kind==="op"
                                            selected:step.num===proof.active&&part.token.i>=proof.lo&&part.token.i<=proof.hi
                                        }
                                        Repeater{
                                            model:part.token.inside
                                            Row{
                                                id:subrow
                                                property string role:modelData.key
                                                spacing:3
                                                Text{
                                                    text:({num:"分子",den:"分母",sub:"下标",sup:"上标",body:"内部"})[subrow.role]
                                                    anchors.verticalCenter:parent.verticalCenter;font.pixelSize:12;color:win.muted
                                                }
                                                Repeater{
                                                    model:modelData.items
                                                    Chip{
                                                        spot:({row:step.num,index:part.token.i,part:subrow.role,sub:index,raw:modelData.raw})
                                                        operation:modelData.kind==="op"
                                                    }
                                                }
                                            }
                                        }
                                    }
                                }
                                Text{visible:!modelData.tokens.length;text:step.value.latex||"输入下一步";font.pixelSize:15;color:win.muted;textFormat:Text.PlainText}
                            }
                            Text{visible:!!step.value.note;text:step.value.note||"";color:win.muted;textFormat:Text.PlainText;elide:Text.ElideRight;width:Math.max(100,scroll.width-80)}
                        }
                    }
                }
            }
            }
            AiSweepEffect{
                id:proofAiSweep
                anchors.fill:parent
                active:proof.aiBusy
                orientation:"vertical"
                badgeText:proof.aiBusy?"✦ AI 正在推演公式…":""
            }
        }
        Rectangle{
            visible:!!proof.aiResult
            Layout.fillWidth:true
            implicitHeight:aiCol.implicitHeight+16
            Layout.preferredHeight:implicitHeight
            radius:8
            color:win.dark?"#1b2330":"#f4f7fc"
            border.width:1
            border.color:Qt.alpha(win.accent,0.45)
            Column{
                id:aiCol;x:12;y:8;width:parent.width-24;spacing:6
                RowLayout{width:parent.width;spacing:6
                    Text{
                        Layout.fillWidth:true
                        font.pixelSize:12;font.bold:true
                        color:proof.aiResult?.mode==="check"?(proof.aiResult?.isEquivalent?(win.dark?"#4ade80":"#15803d"):(win.dark?"#fbbf24":"#b45309")):win.accent
                        text:proof.aiResult?.mode==="check"?(proof.aiResult?.isEquivalent?"✦ AI 核查：推导等价":"✦ AI 核查：发现潜在问题"):"✦ AI 推荐下一步"
                        textFormat:Text.PlainText
                    }
                    Tool{visible:!!proof.aiResult?.nextLatex;height:24;size:11;inset:9;steady:true;text:"采纳并续推";fill:win.accent;tint:"#ffffff";onClicked:proof.applyAiStep()}
                    Tool{height:24;size:11;inset:8;steady:true;text:"忽略";tint:win.muted;onClicked:proof.aiResult=null}
                }
                Text{visible:!!proof.aiResult?.explanation;width:parent.width;wrapMode:Text.Wrap;font.pixelSize:12;color:win.ink;text:String(proof.aiResult?.explanation||"");textFormat:Text.PlainText}
                Repeater{
                    model:win.toArray(proof.aiResult?.issues)
                    Text{width:aiCol.width;wrapMode:Text.Wrap;font.pixelSize:11;color:win.dark?"#fca5a5":"#b91c1c";text:"• "+String(modelData);textFormat:Text.PlainText}
                }
                RowLayout{visible:!!proof.aiResult?.nextLatex;width:parent.width;spacing:8
                    Image{visible:!!proof.aiResult?.nextLatex;source:visible?win.math(String(proof.aiResult.nextLatex)):"";mipmap:true;fillMode:Image.PreserveAspectFit;Layout.maximumHeight:36;Layout.maximumWidth:260}
                    Text{Layout.fillWidth:true;elide:Text.ElideRight;font.pixelSize:11;color:win.muted;text:String(proof.aiResult?.nextLatex||"")+(proof.aiResult?.note?("  // "+proof.aiResult.note):"");textFormat:Text.PlainText}
                }
            }
        }
        Flow{
            Layout.fillWidth:true;spacing:2
            Repeater{
                model:[["括号","pack"],["合并","merge"],["拆开","split"],["结构","slots"],["展开","expand"],["化简","simplify"],["提取","factor"],["约分","cancel"]]
                Tool{text:modelData[0];objectName:"math-"+modelData[1];onClicked:proof.action(modelData[1])}
            }
            Tool{text:"算子";objectName:"operators";onClicked:proof.panel=proof.panel==="operators"?"":"operators"}
            Tool{objectName:"undoStep";text:"撤销";enabled:proof.past.length>0;onClicked:proof.undo(false)}
            Tool{objectName:"redoStep";text:"重做";enabled:proof.future.length>0;onClicked:proof.undo(true)}
        }
        Flickable{
            visible:proof.panel==="operators"||proof.panel==="slots";clip:true
            Layout.fillWidth:true;Layout.preferredHeight:proof.panel==="slots"?62:40
            contentWidth:options.width;contentHeight:height;ScrollBar.horizontal:ScrollBar{}
            Row{
                id:options;spacing:5
                Repeater{
                    model:proof.panel==="operators"?["+","-","=","\\times","\\div"]:[]
                    Tool{text:modelData;onClicked:proof.action(proof.tokens[proof.lo]?.kind==="op"?"replace":"binary",modelData)}
                }
                Repeater{
                    model:proof.panel==="operators"?proof.config.operators.filter(v=>v.enabled):[]
                    Tool{text:modelData.symbol;hint:modelData.label;onClicked:proof.action("template",modelData.template)}
                }
                Repeater{
                    id:slotFields;model:proof.panel==="slots"?proof.parsed?.slots||[]:[]
                    Column{
                        property alias value:slotText.text
                        function edit(){slotText.forceActiveFocus();slotText.selectAll()}
                        Text{text:modelData.label;font.pixelSize:12;color:win.muted}
                        InkField{id:slotText;objectName:"slot"+index;width:120;text:modelData.value;selectByMouse:true;onAccepted:proof.action("rebuild")}
                    }
                }
                Tool{visible:proof.panel==="slots";objectName:"rebuild";text:"应用";onClicked:proof.action("rebuild")}
                Tool{text:"收起";onClicked:proof.panel=""}
            }
        }
        RowLayout{
            visible:proof.panel==="factor"||proof.panel==="cancel";Layout.fillWidth:true
            InkField{id:factor;Layout.fillWidth:true;placeholderText:proof.panel==="factor"?"提取公因式":"输入因子或留空自动约分";onAccepted:take.clicked()}
            Picker{visible:proof.factors.length>0;model:proof.factors;Layout.maximumWidth:120;onActivated:factor.text=currentText}
            Tool{id:take;text:"应用";onClicked:proof.action(proof.panel==="factor"?"take":"reduce",factor.text)}
        }
        Image{
            visible:proof.height>550&&!!source.text
            source:visible?win.math(source.text):"";mipmap:true;fillMode:Image.PreserveAspectFit
            Layout.fillWidth:true;Layout.preferredHeight:Math.min(74,implicitHeight*.63)
        }
        InkField{
            id:source;objectName:"latexSource";Accessible.name:"推导源码";Layout.fillWidth:true;font.pixelSize:16
            placeholderText:"输入 LaTeX，回车续推";selectByMouse:true
            onTextChanged:if(!proof.changing&&activeFocus&&proof.steps[proof.active]&&proof.steps[proof.active].data.latex!==text)proof.updateText()
            Keys.onPressed:e=>{if(!inputMethodComposing)e.accepted=assist.key(e)||proof.handle(e)}
        }
        Assist{host:stage;id:assist;field:source;mathOnly:true;Layout.maximumHeight:win.height<650?64:105}
        RowLayout{
            Layout.fillWidth:true
            InkField{id:note;objectName:"stepNote";Accessible.name:"推导批注";Layout.fillWidth:true;placeholderText:"这一步的依据或批注";onTextEdited:proof.updateText();onAccepted:proof.append(false)}
            Tool{text:"∎ 结论";objectName:"doneStep";tint:proof.steps[proof.active]?.data.done?win.accent:win.muted
                onClicked:proof.edit(Object.assign({},proof.steps[proof.active].data,{done:!proof.steps[proof.active].data.done}),proof.active)}
            Tool{text:"删行";enabled:proof.steps.length>1;onClicked:proof.removeLine()}
        }
        Text{
            id:status;objectName:"proofStatus";Layout.fillWidth:true;elide:Text.ElideRight;textFormat:Text.PlainText;font.pixelSize:13
            color:proof.diagnostics||proof.result?.status==="mismatch"?(win.dark?"#ffad90":"#ad472d"):win.muted
            text:proof.diagnostics||proof.feedback||(proof.result?"第 "+(proof.result.at+1)+" 行    "+({equivalent:"与上一步等价",mismatch:"与上一步不等价",skipped:"未校验   "+(proof.result.reason||"")})[proof.result.status]:
                "同行跨等号自动变号，跨行按 Alt 变号。Shift 连选，双击编辑结构，Ctrl 拖动复制。")
            ToolTip.visible:help.hovered&&truncated;ToolTip.text:text;HoverHandler{id:help}
        }
        RowLayout{
            Layout.fillWidth:true
            Tool{objectName:"verifyStep";text:"校验";onClicked:proof.result=proof.check()}
            Tool{objectName:"addStep";text:"续推";onClicked:proof.append(true)}
            Tool{
                visible:!testing&&((ai.featureCatalog||[]).length>=0&&ai.isFeatureEnabled("formula_assist"))
                steady:true;size:11;height:28;inset:9
                enabled:!proof.aiBusy
                text:proof.aiBusy?"推演中…":"✦ AI 下一步"
                fill:Qt.alpha(win.accent,win.dark?0.16:0.10);tint:win.accent
                onClicked:proof.runAiAssist("next")
            }
            Tool{
                visible:!testing&&((ai.featureCatalog||[]).length>=0&&ai.isFeatureEnabled("formula_assist"))
                steady:true;size:11;height:28;inset:9
                enabled:!proof.aiBusy
                text:"✦ AI 核查"
                tint:win.muted
                onClicked:proof.runAiAssist("check")
            }
            Item{Layout.fillWidth:true}
            Tool{text:proof.discard?"放弃修改":"取消";onClicked:proof.cancel()}
            Tool{text:"写回正文";hint:"写回正文";objectName:"acceptProof";tint:win.accent;fill:win.hover;onClicked:proof.accept()}
        }
    }
    DerivationSettings{id:settings}
}
