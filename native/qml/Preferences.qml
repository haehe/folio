import QtQuick
import QtQuick.Controls
import QtQuick.Layouts
import QtQuick.Dialogs
Popup{
    id:settingsPage;parent:win.contentItem;anchors.centerIn:parent;modal:true;focus:true
    width:Math.min(840,win.width*.92);height:Math.max(320,Math.min(620,win.height*.84));padding:1
    readonly property bool compact:width<650
    readonly property var pages:[
        [0,"外观与通用","settings"],[1,"画布与排版","fit"],[11,"Sheet 模板","sheets"],[2,"PDF 阅读与截取","book"],
        [7,"公式与推导","sigma"],[8,"离线公式识别","crop"],[5,"版本与更新","export"],
        [9,"桌宠联动","star"],[3,"笔记库与学习","library"],[4,"插件","concept"],[6,"快捷键","align"],
        [10,"关于与开源许可","book"]]
    // Sheet 模板（存于全局偏好）：[{name, sheets:[...]}]。
    property var templates:[]
    onAboutToShow:templates=win.readSheetTemplates()
    onAboutToHide:commitTemplates()
    function commitTemplates(){win.writeSheetTemplates(templates)}
    function addTemplate(){
        templates=templates.concat([{name:"模板 "+(templates.length+1),sheets:["定义","特征","原理"]}])
        commitTemplates()
    }
    function updateTemplate(i,patch){
        if(!templates[i])return
        Object.assign(templates[i],patch)
        commitTemplates()
    }
    function removeTemplate(i){
        templates=templates.filter((_,j)=>j!==i)
        commitTemplates()
    }
    readonly property int activeIndex:pages.findIndex(p=>p[0]===tab)
    enter:Transition{NumberAnimation{property:"opacity";from:0;to:1;duration:win.reduced?0:140}}
    Overlay.modal:Rectangle{color:win.dark?"#77000000":"#5535383b"}
    background:Paper{lift:true}
    property int tab:0
    onTabChanged:scroll.contentItem.contentY=0
    FolderDialog{id:modelDir;title:"选择模型目录";onAccepted:store.chooseModel(selectedFolder)}
    component LineText:Text{color:win.ink;font.pixelSize:14;textFormat:Text.PlainText;wrapMode:Text.Wrap}
    component Heading:LineText{font.pixelSize:17;font.bold:true}
    component Option:Tick{
        // UI Automation changes checked without emitting the pointer-only toggled signal.
        signal applied()
        onCheckedChanged:if(visible&&settingsPage.opened)applied()
        width:parent.width;font.pixelSize:13}
    component Divider:Rectangle{width:parent.width;height:1;color:win.line}
    contentItem:RowLayout{
        spacing:0
        Rectangle{
            Layout.preferredWidth:190;Layout.fillHeight:true;visible:!settingsPage.compact;color:win.tools;radius:12
            Rectangle{height:parent.height;width:12;anchors.right:parent.right;color:win.tools}
            Rectangle{height:parent.height;width:1;anchors.right:parent.right;color:win.line}
            Text{x:20;y:17;color:win.ink;font.pixelSize:16;font.bold:true;text:"偏好设置"}
            Flickable{
                y:56;width:parent.width;height:parent.height-100;clip:true;contentHeight:nav.height;boundsBehavior:Flickable.StopAtBounds
                Column{
                    id:nav;spacing:2;x:10;width:parent.width-20
                    Repeater{
                        model:settingsPage.pages
                        Tool{objectName:"settingTab"+modelData[0];width:nav.width;height:36;size:13;aligned:true;inset:11
                            symbol:modelData[2];text:modelData[1];Accessible.checked:settingsPage.tab===modelData[0]
                            tint:Accessible.checked?win.link:win.graphite;fill:Accessible.checked?Qt.alpha(win.link,.11):"transparent"
                            onClicked:settingsPage.tab=modelData[0]}
                    }
                }
            }
            Rectangle{width:parent.width-24;height:1;x:12;y:parent.height-41;color:win.line}
            Text{text:"拾序 Folio  R12";x:20;y:parent.height-30;color:win.muted;font.pixelSize:11}
        }
        ColumnLayout{
            Layout.fillWidth:true;Layout.fillHeight:true;spacing:0
            RowLayout{
                Layout.fillWidth:true;Layout.leftMargin:18;Layout.rightMargin:14;Layout.preferredHeight:56
                Heading{visible:!settingsPage.compact;text:settingsPage.pages[settingsPage.activeIndex][1];font.pixelSize:15;Layout.fillWidth:true}
                Picker{visible:settingsPage.compact;Layout.fillWidth:true;model:settingsPage.pages.map(p=>p[1]);currentIndex:settingsPage.activeIndex
                    onActivated:i=>settingsPage.tab=settingsPage.pages[i][0]}
                Tool{objectName:"closePreferences";symbol:"close";hint:"关闭偏好设置";tint:win.muted;onClicked:settingsPage.close()}
            }
            Rectangle{Layout.fillWidth:true;height:1;color:win.line}
        ScrollView{
            id:scroll;Layout.margins:settingsPage.compact?11:17;Layout.fillWidth:true;Layout.fillHeight:true;clip:true;contentWidth:availableWidth
            Column{
                width:scroll.availableWidth-12;spacing:15
                Column{
                    width:parent.width;visible:settingsPage.tab===0;spacing:15
                    Column{width:parent.width;spacing:5
                        LineText{font.pixelSize:13;color:win.muted;text:"主题"}
                        Picker{objectName:"appearance";width:parent.width;implicitHeight:29;model:["浅色 · 纸白","深色 · 黑蓝"];currentIndex:win.dark?1:0;onActivated:i=>win.dark=i===1}
                    }
                    RangeCard{label:"字体大小";option:"font";current:prefs.fontSize;minimum:12;maximum:30;normal:14;sample:true
                        choices:[[13,"紧凑 13"],[14,"标准 14"],[16,"舒适 16"],[18,"大字 18"],[24,"特大 24"],[30,"超大 30"]];onChosen:n=>prefs.fontSize=n}
                    Option{text:"默认收起左侧栏（Ctrl+\\ 切换）";checked:prefs.defaultFold;onApplied:prefs.defaultFold=checked}
                    Option{text:"减少动态效果";checked:win.reduced;onApplied:win.reduced=checked}
                    Option{objectName:"autoLinkSuggestOption";text:"换行自动检测疑似双链（匹配已有标题与缩略）";checked:prefs.autoLinkSuggest;onApplied:prefs.autoLinkSuggest=checked}
                    Tool{symbol:"book";width:parent.width;aligned:true;text:"版本日志";size:13;onClicked:settingsPage.tab=5
                        Glyph{symbol:"right";width:13;anchors.right:parent.right;anchors.rightMargin:10;anchors.verticalCenter:parent.verticalCenter;tint:win.muted}}
                }
                Column{
                    width:parent.width;visible:settingsPage.tab===1;spacing:18
                    RangeCard{label:"画布排布间距";option:"spacing";current:prefs.spacingScale;minimum:.7;maximum:2.2;step:.05;normal:1
                        choices:[[.75,"紧凑 0.75"],[1,"标准 1"],[1.4,"舒展 1.4"],[1.8,"宽松 1.8"]];onChosen:n=>prefs.spacingScale=n}
                    RangeCard{label:"行引用悬停上下文行数";option:"row";current:win.rowRadius;minimum:0;maximum:6;normal:2
                        choices:[[0,"仅此行"],[1,"前后 1 行"],[2,"前后 2 行"],[4,"前后 4 行"]];onChosen:n=>win.rowRadius=n}
                    Option{text:"开启磁吸拼接";checked:win.magnet;onApplied:win.magnet=checked}
                    LineText{width:parent.width;color:win.muted;font.pixelSize:12;text:"间距在下一次理顺当前簇或全局理序时使用。"}
                }
                Column{
                    width:parent.width;visible:settingsPage.tab===7;spacing:12
                    Heading{text:"自由推导"}
                    LineText{width:parent.width;text:"公式行末按 Enter、Tab、Enter 继续推导。按 P 打开算子，F2 编辑源码。"}
                    Tool{text:"自由推导键位与算子…";tint:win.accent;onClicked:editor.configure()}
                }
                Column{
                    width:parent.width;visible:settingsPage.tab===11;spacing:12
                    Heading{text:"Sheet 模板"}
                    LineText{width:parent.width;color:win.muted;text:"建立常用的 Sheet 结构；新建碎片时可选择是否套用模板。套用后碎片进入 Sheet 制度，可随时一键转为平铺。"}
                    Repeater{model:settingsPage.templates
                        Rectangle{width:parent.width;height:templateColumn.height+22;radius:8;color:win.tools;border.width:1;border.color:win.line
                            Column{id:templateColumn;x:11;y:11;width:parent.width-22;spacing:7
                                RowLayout{width:parent.width;spacing:6
                                    InkField{Layout.fillWidth:true;objectName:"sheetTemplateName"+index;placeholderText:"模板名称";text:modelData.name
                                        onTextEdited:if(text.trim())settingsPage.updateTemplate(index,{name:text.trim()})
                                        onEditingFinished:if(text.trim()&&text!==modelData.name)settingsPage.updateTemplate(index,{name:text.trim()})}
                                    Tool{objectName:"removeSheetTemplate"+index;symbol:"trash";hint:"删除模板";tint:win.muted;onClicked:settingsPage.removeTemplate(index)}
                                }
                                InkField{objectName:"sheetTemplateSheets"+index;Layout.fillWidth:true;width:parent.width;placeholderText:"Sheet 名称，用逗号分隔，例如：定义，特征，原理，例题";text:(modelData.sheets||[]).join("，")
                                    onTextEdited:settingsPage.updateTemplate(index,{sheets:text.split(/[,，、]/).map(s=>s.trim()).filter(Boolean)})
                                    onEditingFinished:settingsPage.updateTemplate(index,{sheets:text.split(/[,，、]/).map(s=>s.trim()).filter(Boolean)})}
                            }
                        }
                    }
                    LineText{visible:!settingsPage.templates.length;width:parent.width;color:win.muted;text:"还没有模板。点击下方按钮新建。"}
                    Tool{objectName:"addSheetTemplate";symbol:"plus";text:"新建模板";tint:win.accent;fill:win.hover;onClicked:settingsPage.addTemplate()}
                }
                Column{
                    width:parent.width;visible:settingsPage.tab===2;spacing:11
                    Option{text:"默认连续阅读";checked:prefs.continuous;onApplied:{prefs.continuous=checked;reader.continuous=checked}}
                    Option{text:"公式框选抗蹭字";checked:store.avoidEdges;onApplied:store.avoidEdges=checked}
                }
                Column{
                    width:parent.width;visible:settingsPage.tab===8;spacing:12
                    Option{text:"识别校验通过后自动转正";enabled:services.worker;checked:store.autoPromote;onApplied:store.autoPromote=checked}
                    Divider{}
                    Heading{width:parent.width;text:!services.worker?"轻量版 · 手动录入":store.ocrAvailable?"离线模型可用":"请配置识别模型"}
                    LineText{width:parent.width;text:services.worker?store.modelFolder:"保留公式原图，可在校对页输入 LaTeX。";color:win.muted}
                    Flow{width:parent.width;spacing:5;enabled:services.worker
                        Picker{model:["自动","优先 DirectML","CPU"];currentIndex:["auto","directml","cpu"].indexOf(store.backend);onActivated:i=>store.backend=["auto","directml","cpu"][i]}
                        Tool{text:"选择目录";onClicked:modelDir.open()}
                        Tool{text:"恢复内置";onClicked:store.chooseModel("")}
                    }
                    LineText{width:parent.width;text:"提供程序不可用时使用 CPU。下载使用固定版本，并校验三个模型文件。";color:win.muted}
                    Flow{width:parent.width;spacing:6;enabled:services.worker
                        Picker{model:["Hugging Face","hf-mirror"];currentIndex:prefs.hfMirror?1:0;onActivated:i=>prefs.hfMirror=i===1}
                        Tool{text:services.busy?"停止传输":"下载模型";onClicked:if(services.busy)services.cancel();else services.fetch(prefs.hfMirror)}
                    }
                    LineText{width:parent.width;text:services.progress}
                }
                Column{
                    width:parent.width;visible:settingsPage.tab===3;spacing:15
                    Heading{text:"当前笔记库"}
                    LineText{width:parent.width;text:store.folder}
                    Tool{text:"文库管理和数据包…";onClicked:{settingsPage.close();vaultPopup.open()}}
                    Divider{}
                    Tool{text:"Chrome 伴读与本地 API…";onClicked:{settingsPage.close();connection.open()}}
                    Tool{text:"番茄钟、日程与闪卡…";onClicked:{settingsPage.close();study.openTab(0)}}
                }
                Column{
                    width:parent.width;visible:settingsPage.tab===9;spacing:12
                    Heading{text:"Kaguya"}
                    LineText{width:parent.width;text:"管理学习计时、日程与闪卡权限。"}
                    Tool{text:"Kaguya 配对与权限…";onClicked:{settingsPage.close();study.openTab(3)}}
                }
                Column{
                    width:parent.width;visible:settingsPage.tab===4;spacing:14
                    Heading{text:"内置写作扩展"}
                    Option{objectName:"pluginEnabled";text:"启用写作统计和公式模板";checked:prefs.extension;onApplied:prefs.extension=checked}
                    LineText{width:parent.width;text:"启用后可从工具栏查看统计，右键复制双链。在公式中输入 avg 并按 Tab 插入平均值模板。以 > 开头的引用使用主题强调色。";color:win.muted}
                    Repeater{model:win.extensions.command||[]
                        Tool{objectName:"pluginStats";text:modelData.title;onClicked:output.text=win.invoke("command",modelData.id)}
                    }
                    Repeater{model:win.extensions.themes||[]
                        Option{text:modelData.title+" · 画布配色";checked:prefs.palette;onApplied:prefs.palette=checked}
                    }
                    Repeater{model:win.extensions.panels||[]
                        Tool{objectName:"pluginPanel";text:"侧栏 · "+modelData.title;onClicked:{settingsPage.close();win.folded=false;win.drawer=win.overlaySide;win.openPanel=modelData.id}}
                    }
                    LineText{id:output;objectName:"pluginOutput";width:parent.width;text:"";visible:prefs.extension}
                }
                Column{
                    width:parent.width;visible:settingsPage.tab===10;spacing:12
                    Heading{objectName:"noticeHeading";text:"拾序 Folio  R12"}
                    LineText{width:parent.width;color:win.muted;text:services.worker?"Windows x64    离线公式识别版":"Windows x64    轻量版"}
                    LineText{width:parent.width;text:"本程序动态链接 Qt 6.8.3，使用 GNU LGPL 第 3 版授权。你可以替换兼容的 Qt 库，也可以为调试修改后的库进行逆向工程。"}
                    LineText{width:parent.width;text:"Qt 对应源码随本版单独提供。获取方式、构建与替换说明见下方文件。原版 Folio 的 MIT 许可和各组件的许可分别适用。"}
                    LineText{width:parent.width;visible:services.worker;text:"公式识别使用 Pix2Text 模型和 ONNX Runtime。DirectML 适用微软软件许可，其中包含数据收集说明。"}
                    Repeater{
                        model:[["README.txt","第三方声明与使用条款"],["Qt/SOURCE.txt","Qt 源码与替换说明"],["components.json","组件与版本清单"],["","打开许可文件夹"]]
                        Tool{objectName:"noticeFile"+index;width:parent.width;aligned:true;symbol:index===3?"library":"book"
                            property url target:services.noticeFile(modelData[0])
                            enabled:target.toString().length>0;text:modelData[1];onClicked:Qt.openUrlExternally(target)}
                    }
                    LineText{visible:!services.noticeFile("README.txt").toString();width:parent.width;color:win.muted;text:"当前目录缺少许可文件，请使用完整解压的发行包。"}
                }
                Column{
                    width:parent.width;visible:settingsPage.tab===5;spacing:10
                    Heading{text:"Folio Native  R12    Windows x64"}
                    LineText{width:parent.width;text:"功能基线 v0.7.0。此便携版只提示上游版本，不自动安装或替换程序。";color:win.muted}
                    Option{text:"启动时检查上游版本";checked:prefs.releasesAtStartup;onApplied:prefs.releasesAtStartup=checked}
                    Option{text:"包含预发布版本";checked:prefs.preRelease;onApplied:prefs.preRelease=checked}
                    InkField{width:parent.width;placeholderText:"可选的 HTTPS 镜像前缀";text:prefs.mirror;onTextEdited:prefs.mirror=text.trim()}
                    Flow{width:parent.width
                        Tool{text:"检查更新";enabled:!services.busy;fill:win.hover;onClicked:services.check(prefs.preRelease,prefs.mirror)}
                        Tool{visible:!!services.info.releaseUrl;text:"查看发布页";onClicked:Qt.openUrlExternally(services.info.releaseUrl)}
                    }
                    LineText{width:parent.width;text:services.release+(services.checkedAt?"    "+services.checkedAt:"")}
                    LineText{width:parent.width;text:services.info.releaseNotes||""}
                    Divider{}
                    Heading{Accessible.role:Accessible.StaticText;Accessible.name:text;text:"上游版本日志"}
                    LineText{width:parent.width;text:services.changelog;lineHeight:1.45}
                }
                LineText{visible:settingsPage.tab===6;width:parent.width;lineHeight:1.8
                    text:"F11    当前窗口进入或退出全屏\nCtrl+Shift+P    独立阅读或放回工作台\nCtrl+K    搜索文库\nCtrl+N    新建碎片\nCtrl+S    写回保存（不关闭）\nCtrl+Z / Ctrl+Y    撤销与重做\nCtrl+Shift+L    学习伴侣\nCtrl+,    偏好设置\nCtrl+F    搜索 PDF\nCtrl+Enter    摘录选区\nShift 拖动    临时按图表裁切或精确选字\nCtrl+滚轮    围绕指针缩放\n[[    双链引用，弹出左侧选行面板；Enter 关联碎片，Tab 展开选行\n\"\"\" 或 :::    插入代码块 / 推导块；Tab 缩进或切换推导原因，Ctrl+Enter 退出块\n**缩略    标题末尾添加别名；标题可直接写 [[双链]] 关联\nF2    编辑已选碎片\nAlt+Enter    查看详情\nCtrl+Shift+F    筛选与复习\nEsc    取消当前操作"}
            }
        }
    }
    }
}
