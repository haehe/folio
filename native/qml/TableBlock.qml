import QtQuick
import QtQuick.Controls
import QtQuick.Layouts

// 可交互表格块（书写页）：点击单元格即可逐一修改内容（Tab/Shift+Tab 切换单元格，最后一格 Tab 自动加行；
// Enter/Shift+Enter 在单元格内换行，Alt+Enter/Alt+Shift+Enter 换到下一/上一行；右键单元格可增删行列）。
// 拖动列边界像 Word 一样调整列宽——加宽某一列时相邻列相应收窄，表格总宽恒等于笔记正文宽度，右边界始终与正文右侧对齐。
// 表格下方提供「加行 / 加列」左键按钮；单元格内换行以 <br> 保存在 Markdown 中；列宽按碎片保存在 views 设置里。
Item {
    id:tableRoot
    objectName:"tableEditor"
    property string text:""
    property var widths:[]          // 持久化的列宽（px）
    property color ink:win.writerInk
    property int activeRow:-1
    property int activeCol:-1
    readonly property bool active:activeRow>=0
    property var grid:({rows:[],sep:[],cols:1,aligns:[]})
    property int rows:0
    property int cols:1
    property int rev:0              // 单元格内容修改后递增，驱动绑定刷新而不重建委托
    property var colWidths:[]
    property bool defaulted:false
    property string selfText:""
    signal edited(string value)
    signal resized(var value)
    signal exitBelow()
    signal navigateOut(int dir)
    signal cellFieldChanged(var field)

    readonly property real barH:24
    function colFloor(){
        const total=Math.max(1,Math.round(width||300))
        return Math.max(16,Math.min(44,Math.floor(total/Math.max(1,cols))))
    }
    readonly property real minCol:colFloor()
    readonly property real totalW:(function(){
        let n=0
        for(let c=0;c<cols;c++)n+=colW(c)
        return n
    })()
    height:flick.height+barH+4
    implicitHeight:height

    function splitLine(line){
        let t=String(line||"").trim()
        if(t.charAt(0)==="|")t=t.slice(1)
        if(t.endsWith("|")){
            let bs=0
            for(let p=t.length-2;p>=0&&t.charAt(p)==="\\";p--)bs++
            if(bs%2===0)t=t.slice(0,-1)
        }
        const out=[];let cur="",slashes=0
        for(let n=0;n<t.length;n++){
            const ch=t.charAt(n)
            if(ch==="\\"){slashes++;continue}
            if(ch==="|"){
                if(slashes%2===1)cur+="\\".repeat(slashes-1)+"|"
                else{cur+="\\".repeat(slashes);out.push(cur.trim());cur=""}
                slashes=0;continue
            }
            cur+="\\".repeat(slashes)+ch;slashes=0
        }
        cur+="\\".repeat(slashes)
        out.push(cur.trim())
        return out
    }
    function parse(src){
        const lines=String(src||"").split("\n").filter(l=>/^\s*\|.*\|\s*$/.test(l))
        if(lines.length<2)return {rows:[[""]],sep:["---"],cols:1,aligns:["left"]}
        const header=splitLine(lines[0])
        const sepRaw=splitLine(lines[1])
        const body=lines.slice(2).map(splitLine)
        const c=Math.max(1,header.length,sepRaw.length,...body.map(r=>r.length))
        const pad=row=>{const out=row.slice();while(out.length<c)out.push("");return out}
        const align=cell=>{const s=String(cell||"").trim();if(s.length>1&&s.charAt(0)===":"&&s.charAt(s.length-1)===":")return "center";if(s.charAt(s.length-1)===":")return "right";return "left"}
        const sep=pad(sepRaw).map(s=>s||"---")
        return {rows:[pad(header)].concat(body.map(pad)),sep:sep,cols:c,aligns:sep.map(align)}
    }
    function equalCols(){
        const c=Math.max(1,cols),total=Math.max(c*32,Math.max(1,Math.round(width||300)))
        const base=Math.floor(total/c),rem=total-base*c,out=[]
        for(let i=0;i<c;i++)out.push(base+(i<rem?1:0))
        return out
    }
    // 归一化：按比例缩放到正文宽度并保证每列不少于下限，总和严格等于正文宽度（右侧边界始终贴齐正文右侧）。
    function normalize(list){
        const c=Math.max(1,cols),total=Math.max(1,Math.round(width||300)),lo=colFloor()
        let arr=[]
        for(let i=0;i<c;i++)arr.push(Math.max(0,Number(list&&list[i])||0))
        let sum=0
        for(let i=0;i<c;i++)sum+=arr[i]
        if(sum<=0){arr=[];for(let i=0;i<c;i++)arr.push(total/c);sum=total}
        arr=arr.map(v=>Math.max(lo,v*total/sum)).map(v=>Math.round(v))
        let diff=total-arr.reduce((a,b)=>a+b,0),guard=0
        while(diff!==0&&guard++<4000){
            let idx=-1
            for(let i=0;i<c;i++){
                if(diff>0){if(idx<0||arr[i]>arr[idx])idx=i}
                else if(arr[i]>lo&&(idx<0||arr[i]<arr[idx]))idx=i
            }
            if(idx<0)break
            if(diff>0){arr[idx]++;diff--}else{arr[idx]--;diff++}
        }
        return arr
    }
    function loadWidths(){
        const c=Math.max(1,cols),saved=Array.isArray(widths)?widths:[]
        if(saved.length===c){
            defaulted=false
            return normalize(saved)
        }
        defaulted=true
        return equalCols()
    }
    function reload(src){
        const p=parse(src)
        grid=p;rows=p.rows.length;cols=p.cols;rev++
        colWidths=loadWidths()
    }
    function colW(c){
        const list=colWidths
        if(list&&list[c]!==undefined)return list[c]
        return Math.max(1,Math.floor(Math.max(1,Math.round(width||300))/Math.max(1,cols)))
    }
    function prefixW(n){
        let x=0
        for(let c=0;c<n&&c<cols;c++)x+=colW(c)
        return x
    }
    function cellAt(r,c){
        const v=rev
        const g=grid
        return (g.rows[r]&&g.rows[r][c]!==undefined)?String(g.rows[r][c]):""
    }
    function escapeCell(value){
        let out="",bs=0
        for(const ch of String(value||"")){
            if(ch==="\\"){bs++;out+="\\";continue}
            if(ch==="|"&&bs%2===0)out+="\\"
            out+=ch;bs=0
        }
        return out
    }
    function buildText(){
        const line=row=>"| "+row.map(v=>escapeCell(v)).join(" | ")+" |"
        const out=[line(grid.rows[0]),line(grid.sep)]
        for(let r=1;r<grid.rows.length;r++)out.push(line(grid.rows[r]))
        return out.join("\n")
    }
    function emitText(){
        const out=buildText()
        selfText=out
        edited(out)
    }
    function setCell(r,c,value){
        if(r<0||c<0||!grid.rows[r]||grid.rows[r][c]===value)return
        grid.rows[r][c]=String(value)
        rev++
        emitText()
    }
    function isRich(s){return /\$|\[\[|`|\*\*|__|!\[/.test(String(s||""))}
    // 单元格内换行：编辑时显示为真实换行，Markdown 中保存为 <br>（GFM 表格单元格的标准换行写法）。
    function brDecode(s){return String(s||"").replace(/<br\s*\/?>/gi,"\n")}
    function brEncode(s){return String(s||"").replace(/\r\n?/g,"\n").replace(/\n/g,"<br>")}
    function alignOf(c){const a=grid.aligns[c];return a==="center"?Text.AlignHCenter:a==="right"?Text.AlignRight:Text.AlignLeft}
    function beginEdit(r,c){
        if(r<0||c<0||r>=rows||c>=cols)return
        activeRow=r;activeCol=c;rev++
        const idx=r*cols+c
        Qt.callLater(()=>{
            const it=cellRep.itemAt(idx)
            if(it&&tableRoot.activeRow===r&&tableRoot.activeCol===c)it.focusField()
        })
    }
    function endEdit(){
        if(activeRow<0&&activeCol<0)return
        activeRow=-1;activeCol=-1;rev++
        cellFieldChanged(null)
    }
    function moveCell(dir){
        if(!active)return
        const total=rows*cols
        let idx=activeRow*cols+activeCol+dir
        // Word 习惯：最后一格按 Tab 自动在末尾新增一行并聚焦到新行第一格。
        if(idx>=total){insertRowAt(rows);return}
        idx=Math.max(0,Math.min(total-1,idx))
        beginEdit(Math.floor(idx/cols),idx%cols)
    }
    function moveRow(dir){
        if(!active)return
        const r=Math.max(0,Math.min(rows-1,activeRow+dir))
        beginEdit(r,activeCol)
    }
    function applyWidths(next){
        defaulted=false
        colWidths=normalize(next)
        resized(colWidths.slice())
    }
    // 在指定行之前插入一行空行（idx===rows 表示追加到末尾）。
    function insertRowAt(idx){
        if(cols<=0)return
        endEdit()
        const at=Math.max(0,Math.min(rows,idx))
        const row=[]
        for(let i=0;i<cols;i++)row.push("")
        grid.rows.splice(at,0,row)
        rows=grid.rows.length
        rev++
        emitText()
        beginEdit(at,0)
    }
    // 删除指定行（至少保留一行；删除表头行时下一行自动成为新表头，分隔行与对齐保留）。
    function deleteRow(idx){
        if(rows<=1||idx<0||idx>=rows)return
        endEdit()
        grid.rows.splice(idx,1)
        rows=grid.rows.length
        rev++
        emitText()
        beginEdit(Math.min(idx,rows-1),Math.min(activeCol<0?0:activeCol,cols-1))
    }
    // 在指定列之前插入一列空列（idx===cols 表示追加到最右）；宽度按比例重新分配，总宽不变。
    function insertColAt(idx){
        if(rows<=0)return
        endEdit()
        const at=Math.max(0,Math.min(cols,idx))
        for(const r of grid.rows)r.splice(at,0,"")
        grid.sep.splice(at,0,"---")
        grid.aligns.splice(at,0,"left")
        cols=grid.cols=grid.rows[0].length
        defaulted=false
        const prev=colWidths.slice(),oldSum=prev.reduce((a,b)=>a+b,0)||1
        const next=[]
        for(let i=0;i<cols;i++)next.push(i===at?oldSum/cols:prev[i<at?i:i-1]*(cols-1)/cols)
        colWidths=normalize(next)
        resized(colWidths.slice())
        rev++
        emitText()
        beginEdit(0,at)
    }
    // 删除指定列（至少保留一列）：剩余列按比例铺满正文宽度，右边界仍贴齐。
    function deleteCol(idx){
        if(cols<=1||idx<0||idx>=cols)return
        endEdit()
        for(const r of grid.rows)r.splice(idx,1)
        grid.sep.splice(idx,1)
        grid.aligns.splice(idx,1)
        cols=grid.cols=grid.rows[0].length
        const prev=colWidths.slice()
        const next=[]
        for(let i=0;i<cols;i++)next.push(prev[i<idx?i:i+1])
        colWidths=normalize(next)
        resized(colWidths.slice())
        rev++
        emitText()
        beginEdit(0,Math.min(idx,cols-1))
    }
    // 末尾追加一行（空行），并把焦点放到新行第一格，方便继续输入。
    function addRow(){insertRowAt(rows)}
    // 末尾追加一列（空列）：旧列按比例让出宽度，新列均分剩余，总宽仍等于正文宽度。
    function addCol(){insertColAt(cols)}
    // 拖动列边界：只在这条边界两侧的两列之间转移宽度，表格总宽不变、右边界保持贴齐。
    function dragBoundary(c,start,dx){
        if(cols<2||c<0||c>=cols-1)return
        const base=(start&&start.length===cols)?start:colWidths
        const pair=base[c]+base[c+1],lo=colFloor()
        let w=Math.round(base[c]+dx)
        w=Math.max(lo,Math.min(pair-lo,w))
        const next=base.slice()
        next[c]=w;next[c+1]=pair-w
        colWidths=next
    }
    function commitWidths(){resized(colWidths.slice())}
    function resetWidths(){
        defaulted=false
        colWidths=equalCols()
        commitWidths()
    }
    onWidthChanged:{
        if(cols<=0||width<80)return
        if(colWidths.length!==cols)colWidths=loadWidths()
        else colWidths=normalize(colWidths)
    }
    onTextChanged:if(text!==selfText)reload(text)
    Component.onCompleted:reload(text)

    Flickable{
        id:flick
        width:parent.width;height:gridBox.height
        contentWidth:width;contentHeight:height
        interactive:false;clip:true
        Item{
            id:gridBox
            width:tableRoot.width
            height:cellGrid.implicitHeight
            GridLayout{
                id:cellGrid
                x:0;y:0;columns:tableRoot.cols;columnSpacing:0;rowSpacing:0;width:gridBox.width
                Repeater{
                    id:cellRep
                    model:tableRoot.rows*tableRoot.cols
                    Rectangle{
                        id:cellRect
                        objectName:"tableCell-"+r+"-"+c
                        readonly property int r:Math.floor(index/Math.max(1,tableRoot.cols))
                        readonly property int c:index%Math.max(1,tableRoot.cols)
                        readonly property bool cellEditing:tableRoot.activeRow===r&&tableRoot.activeCol===c
                        readonly property string value:tableRoot.cellAt(r,c)
                        readonly property bool rich:tableRoot.isRich(value)
                        Layout.preferredWidth:tableRoot.colW(c)
                        Layout.minimumWidth:tableRoot.colW(c)
                        Layout.maximumWidth:tableRoot.colW(c)
                        Layout.fillHeight:true
                        implicitHeight:Math.max(34,(cellEditing?cellEdit.implicitHeight:(rich?cellView.implicitHeight:cellPlain.implicitHeight))+16)
                        radius:0
                        color:r===0?(win.dark?"#232a2e":"#f1f3ef"):(cellEditing?(win.dark?"#1b2a38":"#f3f8ff"):"transparent")
                        border.width:1
                        border.color:cellEditing?win.accent:win.writerLine
                        function focusField(){
                            cellEdit.forceActiveFocus()
                            var n=tableRoot.brDecode(tableRoot.cellAt(r,c))
                            cellEdit.text=n
                            cellEdit.cursorPosition=n.length
                        }
                        Text{
                            id:cellPlain
                            objectName:"tableCellText-"+r+"-"+c
                            visible:!cellRect.cellEditing&&!cellRect.rich
                            x:7;y:7;width:Math.max(1,parent.width-16)
                            text:tableRoot.brDecode(cellRect.value);textFormat:Text.PlainText;wrapMode:Text.Wrap
                            horizontalAlignment:tableRoot.alignOf(cellRect.c)
                            color:tableRoot.ink
                            font.pixelSize:Math.round((cellRect.r===0?13.5:13)*win.fontScale)
                            font.bold:cellRect.r===0
                        }
                        Content{
                            id:cellView
                            visible:!cellRect.cellEditing&&cellRect.rich
                            x:7;y:7;width:Math.max(1,parent.width-16)
                            body:visible?cellRect.value:"";px:13;ink:tableRoot.ink;strong:cellRect.r===0;allowPeek:false
                        }
                        TextEdit{
                            id:cellEdit;objectName:"tableCellField"
                            visible:cellRect.cellEditing
                            x:7;y:6;width:Math.max(1,parent.width-16)
                            textFormat:TextEdit.PlainText;wrapMode:TextEdit.Wrap
                            color:tableRoot.ink;font.pixelSize:Math.round(13*win.fontScale)
                            selectByMouse:true;selectionColor:win.accent;selectedTextColor:win.dark?"#080808":"white"
                            padding:0
                            onTextChanged:if(visible)tableRoot.setCell(cellRect.r,cellRect.c,tableRoot.brEncode(text))
                            onActiveFocusChanged:{
                                if(activeFocus)tableRoot.cellFieldChanged(cellEdit)
                                else if(tableRoot.activeRow===cellRect.r&&tableRoot.activeCol===cellRect.c&&tableRoot.active){
                                    tableRoot.cellFieldChanged(null)
                                    tableRoot.endEdit()
                                }
                            }
                            Keys.onPressed:e=>{
                                if(typeof writer!=="undefined"&&writer&&writer.keys(e)){e.accepted=true;return}
                                if((e.key===Qt.Key_Return||e.key===Qt.Key_Enter)&&(e.modifiers&Qt.ControlModifier)){
                                    tableRoot.endEdit();tableRoot.exitBelow();e.accepted=true
                                }else if(e.key===Qt.Key_Tab||e.key===Qt.Key_Backtab){
                                    tableRoot.moveCell((e.key===Qt.Key_Backtab||(e.modifiers&Qt.ShiftModifier))?-1:1);e.accepted=true
                                }else if((e.key===Qt.Key_Return||e.key===Qt.Key_Enter)&&(e.modifiers&Qt.AltModifier)){
                                    // Alt+Enter / Alt+Shift+Enter：换到下一行/上一行同列（普通 Enter 留在单元格内换行）
                                    tableRoot.moveRow((e.modifiers&Qt.ShiftModifier)?-1:1);e.accepted=true
                                }else if(e.key===Qt.Key_Up&&!(e.modifiers&(Qt.ShiftModifier|Qt.ControlModifier|Qt.AltModifier))){
                                    if(!cellEdit.text.slice(0,cellEdit.cursorPosition).includes("\n")){
                                        if(cellRect.r>0)tableRoot.beginEdit(cellRect.r-1,cellRect.c)
                                        else{tableRoot.endEdit();tableRoot.navigateOut(-1)}
                                        e.accepted=true
                                    }
                                }else if(e.key===Qt.Key_Down&&!(e.modifiers&(Qt.ShiftModifier|Qt.ControlModifier|Qt.AltModifier))){
                                    if(!cellEdit.text.slice(cellEdit.cursorPosition).includes("\n")){
                                        if(cellRect.r<tableRoot.rows-1)tableRoot.beginEdit(cellRect.r+1,cellRect.c)
                                        else{tableRoot.endEdit();tableRoot.navigateOut(1)}
                                        e.accepted=true
                                    }
                                }else if(e.key===Qt.Key_Escape){
                                    tableRoot.endEdit();e.accepted=true
                                }
                            }
                        }
                        TapHandler{
                            enabled:!cellRect.cellEditing
                            acceptedButtons:Qt.LeftButton
                            onSingleTapped:tableRoot.beginEdit(cellRect.r,c)
                        }
                        TapHandler{
                            acceptedButtons:Qt.RightButton
                            onSingleTapped:ev=>{
                                tableRoot.endEdit()
                                cellMenu.row=cellRect.r;cellMenu.col=cellRect.c
                                const p=cellRect.mapToItem(tableRoot,ev.position.x,ev.position.y)
                                cellMenu.popup(tableRoot,p.x,p.y)
                            }
                        }
                        HoverHandler{id:cellHover;cursorShape:cellRect.cellEditing?Qt.IBeamCursor:Qt.PointingHandCursor}
                    }
                }
            }
            // 列宽拖拽手柄：像 Word 一样拖动列边界调整横向宽度（相邻列让位、右边界不动），双击恢复等宽。
            Repeater{
                model:Math.max(0,tableRoot.cols-1)
                Item{
                    id:handleItem
                    property real startX:0
                    property var startWidths:[]
                    x:tableRoot.prefixW(index+1)-4;y:0;width:8;height:gridBox.height;z:5
                    Rectangle{
                        anchors.horizontalCenter:parent.horizontalCenter
                        width:hm.pressed||hm.containsMouse?3:1
                        height:parent.height
                        color:hm.pressed||hm.containsMouse?win.accent:win.writerLine
                    }
                    MouseArea{
                        id:hm
                        anchors.fill:parent;hoverEnabled:true;cursorShape:Qt.SplitHCursor;preventStealing:true
                        // 用 tableRoot 坐标系计算拖动位移，手柄自身移动不会反过来影响读数，避免拖动抖动。
                        onPressed:m=>{
                            tableRoot.endEdit()
                            handleItem.startX=hm.mapToItem(tableRoot,m.x,m.y).x
                            handleItem.startWidths=tableRoot.colWidths.slice()
                        }
                        onPositionChanged:m=>{
                            if(!pressed)return
                            const cur=hm.mapToItem(tableRoot,m.x,m.y).x
                            tableRoot.dragBoundary(index,handleItem.startWidths,cur-handleItem.startX)
                        }
                        onReleased:tableRoot.commitWidths()
                        onDoubleClicked:tableRoot.resetWidths()
                    }
                }
            }
        }
    }
    // 左键一键加行 / 加列
    Row{
        id:addBar
        x:0;y:flick.height+4;height:tableRoot.barH;spacing:2
        Tool{
            objectName:"tableAddRow"
            height:20;size:11;inset:6;symbol:"plus";text:"加行";hint:"在表格末尾增加一行";tint:win.writerMuted
            onClicked:tableRoot.addRow()
        }
        Tool{
            objectName:"tableAddCol"
            height:20;size:11;inset:6;symbol:"plus";text:"加列";hint:"在表格右侧增加一列";tint:win.writerMuted
            onClicked:tableRoot.addCol()
        }
        Text{
            visible:tableRoot.cols>1
            anchors.verticalCenter:parent.verticalCenter
            leftPadding:6
            text:"拖边界调宽 · 右键增删行列 · Enter 换行"
            font.pixelSize:10;color:win.writerMuted;textFormat:Text.PlainText
        }
    }
    // 单元格右键菜单：插入/删除行与列（Word 式表格编辑补全）。
    FolioMenu{
        id:cellMenu;objectName:"tableCellMenu";width:190
        property int row:-1
        property int col:-1
        FolioOption{heading:true;enabled:false;text:cellMenu.row>=0?("第 "+(cellMenu.row+1)+" 行 · 第 "+(cellMenu.col+1)+" 列"):""}
        FolioOption{objectName:"tableMenuInsertRowAbove";symbol:"plus";text:"在上方插入行";onTriggered:tableRoot.insertRowAt(cellMenu.row)}
        FolioOption{objectName:"tableMenuInsertRowBelow";symbol:"plus";text:"在下方插入行";onTriggered:tableRoot.insertRowAt(cellMenu.row+1)}
        FolioOption{objectName:"tableMenuDeleteRow";symbol:"trash";destructive:true;text:"删除本行";enabled:tableRoot.rows>1;onTriggered:tableRoot.deleteRow(cellMenu.row)}
        MenuRule{}
        FolioOption{objectName:"tableMenuInsertColLeft";symbol:"plus";text:"在左侧插入列";onTriggered:tableRoot.insertColAt(cellMenu.col)}
        FolioOption{objectName:"tableMenuInsertColRight";symbol:"plus";text:"在右侧插入列";onTriggered:tableRoot.insertColAt(cellMenu.col+1)}
        FolioOption{objectName:"tableMenuDeleteCol";symbol:"trash";destructive:true;text:"删除本列";enabled:tableRoot.cols>1;onTriggered:tableRoot.deleteCol(cellMenu.col)}
    }
}
