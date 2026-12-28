import QtQuick
import QtQuick.Controls
import QtQuick.Layouts
import QtQuick.Dialogs
import "OperatorMeta.js" as OpMeta
Popup{
    id:settingsPage;parent:win.contentItem;anchors.centerIn:parent;modal:true;focus:true;z:200
    width:Math.min(840,win.width*.92);height:Math.max(320,Math.min(620,win.height*.84));padding:1
    readonly property bool compact:width<650
    readonly property var pages:[
        [0,"外观与通用","settings"],[1,"画布与排版","fit"],[12,"关系图","t-spotlight"],[13,"AI 与接口","star"],[14,"助手调参与性格","concept"],[11,"Sheet 模板","sheets"],[2,"PDF 阅读与截取","book"],
        [7,"公式与推导","sigma"],[8,"离线公式识别","crop"],[5,"版本与更新","export"],
        [9,"桌宠联动","star"],[3,"笔记库与学习","library"],[4,"插件","concept"],[6,"快捷键","align"],
        [10,"关于与开源许可","book"]]
    // Sheet 模板（存于全局偏好）：[{name, sheets:[...]}]。
    property var templates:[]
    property bool showAiKey:false
    property string aiTestText:""
    property bool aiTestOk:false
    property var aiDbStats:({})
    property string vaultPersonaText:""
    onAboutToShow:{templates=win.readSheetTemplates();aiDbStats=store.aiStats()||{};vaultPersonaText=store.vaultState("ai-vault-persona","")}
    onTabChanged:{scroll.contentItem.contentY=0;if(tab===13){aiDbStats=store.aiStats()||{};vaultPersonaText=store.vaultState("ai-vault-persona","")}}
    Connections{
        target:ai
        function onTestFinished(ok,message,latencyMs){
            settingsPage.aiTestOk=!!ok
            settingsPage.aiTestText=message||""
        }
    }
    onAboutToHide:commitTemplates()
    function commitTemplates(){win.writeSheetTemplates(templates)}
    function addTemplate(){
        templates=templates.concat([{name:"模板 "+(templates.length+1),sheets:["定义","特征","原理"],persona:"",slotPrompts:({})}])
        commitTemplates()
    }
    function updateTemplateSlotPrompt(i,slotName,promptText){
        if(!templates[i]||!slotName)return
        const sp=Object.assign({},templates[i].slotPrompts||{})
        if(promptText.trim())sp[slotName]=promptText.trim()
        else delete sp[slotName]
        templates[i].slotPrompts=sp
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
    Overlay.modal:Rectangle{
        color:win.dark?"#77000000":"#5535383b"
        MouseArea{
            anchors.fill:parent;hoverEnabled:true;acceptedButtons:Qt.AllButtons;preventStealing:true
            onPressed:m=>{m.accepted=true;settingsPage.close()}
            onWheel:e=>e.accepted=true
            HoverHandler{blocking:true}
        }
    }
    background:Paper{
        lift:true
        MouseArea{
            anchors.fill:parent;hoverEnabled:true;acceptedButtons:Qt.AllButtons;preventStealing:true
            onPressed:m=>m.accepted=true
            onWheel:e=>e.accepted=true
            HoverHandler{blocking:true}
        }
    }
    property int tab:0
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
                    Option{text:"固定常驻左侧栏（关闭时鼠标移至左边缘自动滑出）";checked:prefs.sidebarPinned;onApplied:{prefs.sidebarPinned=checked;prefs.defaultFold=!checked;win.folded=!checked;win.sideHoverOpen=false}}
                    Option{text:"减少动态效果";checked:win.reduced;onApplied:win.reduced=checked}
                    Option{objectName:"autoLinkSuggestOption";text:"换行自动检测疑似双链（匹配已有标题与缩略）";checked:prefs.autoLinkSuggest;onApplied:prefs.autoLinkSuggest=checked}
                    Tool{symbol:"book";width:parent.width;aligned:true;text:"版本日志";size:13;onClicked:settingsPage.tab=5
                        Glyph{symbol:"right";width:13;anchors.right:parent.right;anchors.rightMargin:10;anchors.verticalCenter:parent.verticalCenter;tint:win.muted}}
                    Tool{visible:!testing;symbol:"star";width:parent.width;aligned:true;text:"打开交互式使用教程（从头体验）";size:13;tint:win.accent;fill:Qt.alpha(win.accent,win.dark?0.16:0.09)
                        onClicked:{settingsPage.close();win.openInteractiveTutorial(false)}}
                    Tool{visible:!testing;symbol:"concept";width:parent.width;aligned:true;text:"意见箱 · 反馈与建议（自动带当前情景）";size:13;tint:"#f97316";fill:Qt.alpha("#f97316",win.dark?0.16:0.09)
                        onClicked:{settingsPage.close();Qt.callLater(()=>win.openFeedbackBox())}}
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
                    width:parent.width;visible:settingsPage.tab===12;spacing:18
                    RangeCard{label:"选中节点鱼眼铺开幅度";option:"graphFisheye";current:prefs.graphFisheyeStrength;minimum:0;maximum:0.6;step:0.02;normal:0.32
                        choices:[[0,"关闭 0"],[0.18,"轻柔 0.18"],[0.32,"标准 0.32"],[0.5,"强烈 0.50"]];onChosen:n=>prefs.graphFisheyeStrength=n}
                    RangeCard{label:"鼠标滑动影响幅度";option:"graphMouseInfluence";current:prefs.graphMouseInfluence;minimum:0;maximum:1;step:0.05;normal:0.2
                        choices:[[0,"锁定节点 0"],[0.2,"轻微随动 0.2"],[0.5,"适中 0.5"],[1,"完全跟随 1.0"]];onChosen:n=>prefs.graphMouseInfluence=n}
                    LineText{width:parent.width;color:win.muted;font.pixelSize:12;text:"鱼眼效果默认从当前选中或聚焦的节点向外铺开。调整「鼠标滑动影响幅度」可控制指针移动对鱼眼中心的偏移程度；设为 0 时完全锁定在选中节点上。"}
                }
                Column{
                    id:aiTabCol
                    width:parent.width;visible:settingsPage.tab===13;spacing:14
                    Heading{text:"AI 模型接入（兼容 OpenAI 协议）"}
                    LineText{width:parent.width;color:win.muted;font.pixelSize:12;text:"API Key 仅保存在本机 FolioNative.ini，绝不写入笔记库或 Git。不填 API Key 时，本地笔记、画布、PDF、公式推导、闪卡与离线向量检索均可完整使用。"}
                    readonly property var activeProv: {
                        const list = ai.providerCatalog || []
                        for (let i = 0; i < list.length; i++) if (list[i].id === ai.activeProviderId) return list[i]
                        return list.length ? list[list.length - 1] : ({ id: "custom", name: "自定义兼容", baseUrl: "", models: [], requiresKey: true, hint: "" })
                    }
                    Flow{
                        width:parent.width;spacing:6
                        Repeater{
                            model:ai.providerCatalog||[]
                            Tool{
                                size:12;height:28;inset:10;steady:true
                                text:String(modelData.name||"")
                                readonly property bool sel:ai.activeProviderId===modelData.id
                                fill:sel?Qt.alpha(win.accent,win.dark?0.22:0.13):win.soft
                                tint:sel?win.accent:win.ink
                                hint:String(modelData.hint||"")
                                onClicked:{
                                    settingsPage.aiTestText=""
                                    ai.applyProvider(modelData.id,"")
                                }
                            }
                        }
                    }
                    LineText{
                        visible:!!aiTabCol.activeProv?.hint
                        width:parent.width;font.pixelSize:11;color:win.muted
                        text:String(aiTabCol.activeProv?.name||"")+" · "+String(aiTabCol.activeProv?.hint||"")
                    }
                    Column{width:parent.width;spacing:5
                        LineText{font.pixelSize:12;color:win.muted;text:"API Key（各厂商独立记忆）"}
                        RowLayout{width:parent.width;spacing:6
                            InkField{id:aiKeyField;objectName:"aiApiKeyField";Layout.fillWidth:true
                                echoMode:settingsPage.showAiKey?TextInput.Normal:TextInput.Password
                                placeholderText:aiTabCol.activeProv?.requiresKey===false?"本地接口可留空":"sk-..."
                                text:ai.apiKey
                                onTextEdited:ai.apiKey=text.trim()
                                onEditingFinished:ai.apiKey=text.trim()}
                            Tool{width:54;height:30;size:12;text:settingsPage.showAiKey?"隐藏":"显示"
                                onClicked:settingsPage.showAiKey=!settingsPage.showAiKey}
                        }
                    }
                    Column{width:parent.width;spacing:5
                        LineText{font.pixelSize:12;color:win.muted;text:"Base URL"}
                        InkField{objectName:"aiBaseUrlField";width:parent.width
                            placeholderText:String(aiTabCol.activeProv?.baseUrl||"https://api.deepseek.com/v1")
                            text:ai.baseUrl
                            onEditingFinished:ai.baseUrl=text.trim()}
                    }
                    Column{width:parent.width;spacing:5
                        LineText{font.pixelSize:12;color:win.muted;text:"模型名称"}
                        InkField{objectName:"aiModelField";width:parent.width
                            placeholderText:"deepseek-chat"
                            text:ai.model
                            onEditingFinished:ai.model=text.trim()}
                        Flow{
                            visible:(aiTabCol.activeProv?.models||[]).length>0
                            width:parent.width;spacing:5
                            Repeater{
                                model:aiTabCol.activeProv?.models||[]
                                Tool{
                                    size:11;height:24;inset:8;steady:true
                                    text:String(modelData)
                                    readonly property bool sel:ai.model===String(modelData)
                                    fill:sel?Qt.alpha(win.accent,win.dark?0.2:0.12):win.tools
                                    tint:sel?win.accent:win.muted
                                    onClicked:ai.model=String(modelData)
                                }
                            }
                        }
                    }
                    Row{spacing:10
                        Tool{objectName:"aiTestBtn";text:ai.busy?"测试中…":"测试连接";size:12;height:30;inset:12
                            enabled:!ai.busy&&ai.configured
                            fill:"#2563eb";tint:"#ffffff"
                            onClicked:{settingsPage.aiTestText="正在连接…";settingsPage.aiTestOk=true;ai.testConnection()}}
                        LineText{visible:!!settingsPage.aiTestText;anchors.verticalCenter:parent.verticalCenter
                            font.pixelSize:12
                            color:settingsPage.aiTestOk?(win.dark?"#86efac":"#15803d"):(win.dark?"#fca5a5":"#b91c1c")
                            text:settingsPage.aiTestText}
                    }
                    Divider{}
                    Column{width:parent.width;spacing:6
                        LineText{font.pixelSize:12;color:win.muted;text:"全局 AI 介入等级（高档位包含低档全部能力，切换将触发交接动画）"}
                        Flow{width:parent.width;spacing:6
                            Repeater{model:OpMeta.TIERS
                                Tool{size:12;height:28;inset:10
                                    text:modelData.name+(modelData.tier>0?" · "+modelData.levelTag:"")
                                    fill:ai.injectionTier===modelData.tier?Qt.alpha(OpMeta.accent(modelData.tier,win.dark),0.16):win.soft
                                    tint:ai.injectionTier===modelData.tier?OpMeta.accent(modelData.tier,win.dark):win.ink
                                    onClicked:ai.injectionTier=modelData.tier}
                            }
                        }
                    }
                    Column{width:parent.width;spacing:5
                        LineText{font.pixelSize:12;color:win.muted;text:"当前笔记库画像（注入到 System 前缀，命中 DeepSeek 缓存）"}
                        InkField{width:parent.width
                            placeholderText:"例如：大二 EEE · STM32 与信号系统 · 保留英文术语，精炼 bullet"
                            text:settingsPage.vaultPersonaText
                            onEditingFinished:{settingsPage.vaultPersonaText=text.trim();store.setVaultState("ai-vault-persona",text.trim())}}
                    }
                    Row{spacing:8
                        Tool{height:28;size:11;inset:10;steady:true;text:"✦ Grill-Me 打底个性化助手"
                            fill:Qt.alpha(win.accent,win.dark?0.18:0.11);tint:win.accent
                            onClicked:win.openProfileWizard()}
                        Tool{height:28;size:11;inset:10;steady:true;text:"前往助手调参与性格 →"
                            fill:win.soft;tint:win.ink
                            onClicked:settingsPage.tab=14}
                    }
                    Option{text:"Athena / Nyx 高阶综合自动使用 DeepSeek Reasoner（需官方接口）";checked:ai.useReasonerAtHighTier;onApplied:ai.useReasonerAtHighTier=checked}
                    Option{objectName:"aiAutoLinkSaveOption";text:"保存碎片时自动执行 AI 语义找双链（命中缓存 0 消耗）";checked:prefs.aiAutoLinkOnSave;onApplied:prefs.aiAutoLinkOnSave=checked}
                    Option{objectName:"aiSmartSortOption";text:"长条重排「智能排序」启用 AI 语义排序（Metis Lv.2+ 默认开启）";checked:prefs.aiSmartSortEnabled;onApplied:prefs.aiSmartSortEnabled=checked}
                    Divider{}
                    Column{width:parent.width;spacing:8
                        RowLayout{width:parent.width;spacing:8
                            Column{Layout.fillWidth:true;spacing:2
                                LineText{font.pixelSize:13;font.bold:true;text:"AI 功能授权与能力明细"}
                                LineText{font.pixelSize:11;color:win.muted;text:"当前已启用 " + ai.enabledFeatureCount + " / " + (ai.featureCatalog||[]).length + " 项能力 · 所有写回均须提案核对并支持 Ctrl+Z 撤回"}
                            }
                            Tool{height:28;size:11;inset:10;steady:true;text:"授权窗口…"
                                fill:win.dark?"#1e324d":Qt.alpha(win.accent,0.14);tint:win.dark?"#93c5fd":win.accent
                                onClicked:win.openAiPermissions()}
                            Tool{height:28;size:11;inset:10;steady:true;text:"全部启用"
                                fill:win.soft;tint:win.ink
                                onClicked:{ai.enableAllFeatures();win.notify("已启用全部 AI 功能权限")}}
                            Tool{height:28;size:11;inset:9;steady:true;text:"恢复默认"
                                fill:"transparent";tint:win.muted
                                onClicked:{ai.resetFeatureOverrides();win.notify("已恢复当前档位默认权限")}}
                        }
                        Column{width:parent.width;spacing:4
                            Repeater{model:ai.featureCatalog||[]
                                RowLayout{width:parent.width;spacing:8
                                    Rectangle{Layout.preferredWidth:6;Layout.preferredHeight:6;radius:3
                                        color:modelData.enabled?(win.dark?"#4ade80":"#16a34a"):Qt.alpha(win.muted,0.4)}
                                    Text{Layout.preferredWidth:146;text:modelData.name;font.pixelSize:12;color:modelData.enabled?win.ink:win.muted;elide:Text.ElideRight;textFormat:Text.PlainText}
                                    Text{Layout.fillWidth:true;text:modelData.description;font.pixelSize:11;color:win.muted;elide:Text.ElideRight;textFormat:Text.PlainText}
                                    Text{text:modelData.writesViaProposal?"提案":"只读";font.pixelSize:10;color:modelData.writesViaProposal?(win.dark?"#fbbf24":"#b45309"):win.muted;textFormat:Text.PlainText}
                                }
                            }
                        }
                    }
                    Divider{}
                    Column{width:parent.width;spacing:6
                        LineText{font.pixelSize:13;font.bold:true;text:"本地离线 ONNX 向量 RAG（multilingual-e5-small）"}
                        LineText{width:parent.width;font.pixelSize:12
                            color:ai.localEmbedAvailable?(win.dark?"#86efac":"#15803d"):win.muted
                            text:ai.localEmbedStatus}
                        LineText{visible:ai.localEmbedAvailable;width:parent.width;font.pixelSize:11;color:win.muted
                            text:"已向量化 "+ai.localEmbedIndexedCount+" / "+ai.localEmbedTotalCount+" 张碎片 · 384 维中英跨语种 · 全离线 0 Token，与 FTS5 和双链图谱三路融合检索"}
                        Row{spacing:8;visible:ai.localEmbedAvailable
                            Tool{height:28;size:11;inset:10;steady:true
                                enabled:!ai.localEmbedIndexing
                                text:ai.localEmbedIndexing?"向量化中…":"增量同步向量"
                                fill:win.dark?"#1e324d":Qt.alpha(win.accent,0.14);tint:win.dark?"#93c5fd":win.accent
                                onClicked:ai.syncLocalEmbeddings(false)}
                            Tool{height:28;size:11;inset:10;steady:true
                                enabled:!ai.localEmbedIndexing
                                text:"全量重建向量"
                                fill:win.soft;tint:win.ink
                                onClicked:ai.syncLocalEmbeddings(true)}
                        }
                    }
                    Divider{}
                    LineText{width:parent.width;color:win.muted;font.pixelSize:12
                        text:"今日消耗：" + ai.todayTotalTokens + " tokens（输入 " + ai.todayPromptTokens + " / 输出 " + ai.todayCompletionTokens + " · " + ai.todayRequests + " 次请求）"}
                    LineText{width:parent.width;color:win.muted;font.pixelSize:12
                        text:"Layer 3 本地缓存 (ai.db)：产物 " + (settingsPage.aiDbStats.artifactCount||0)
                            + " 条 · 向量 " + (settingsPage.aiDbStats.embeddingCount||0)
                            + " 条 · 任务 " + (settingsPage.aiDbStats.jobCount||0)
                            + " · 提案 " + (settingsPage.aiDbStats.proposalCount||0)
                            + " · " + Math.round((settingsPage.aiDbStats.dbBytes||0)/1024) + " KB"}
                }
                Column{
                    width:parent.width;visible:settingsPage.tab===14;spacing:16
                    readonly property var prof: ai.effectiveProfile || ({})
                    readonly property bool isVaultScope: ai.hasVaultProfileOverride
                    // Scope & Grill-Me Header
                    Rectangle{
                        id:scopeCard
                        width:parent.width;radius:10;color:win.tools;border.width:1;border.color:win.line
                        implicitHeight:scopeCol.implicitHeight+22;height:implicitHeight
                        readonly property bool isVaultScope: ai.hasVaultProfileOverride
                        Column{
                            id:scopeCol;x:14;y:11;width:parent.width-28;spacing:8
                            RowLayout{
                                width:parent.width;spacing:8
                                Rectangle{
                                    height:22;radius:5;width:scBadge.implicitWidth+14
                                    color:scopeCard.isVaultScope?Qt.alpha("#f59e0b",win.dark?0.24:0.14):Qt.alpha(win.accent,win.dark?0.22:0.12)
                                    Text{
                                        id:scBadge;anchors.centerIn:parent;font.pixelSize:11;font.bold:true
                                        color:scopeCard.isVaultScope?(win.dark?"#fbbf24":"#b45309"):win.accent
                                        text:scopeCard.isVaultScope?"当前库独立覆盖":"全局个人配置"
                                    }
                                }
                                Item{Layout.fillWidth:true}
                                Tool{height:28;size:11;inset:10;steady:true;text:"✦ Grill-Me 打底"
                                    fill:Qt.alpha(win.accent,win.dark?0.22:0.13);tint:win.accent
                                    hint:"3–4 轮对话定调你的专属助手性格、参数与长期准则"
                                    onClicked:win.openProfileWizard()}
                                Tool{height:28;size:11;inset:9;steady:true;text:scopeCard.isVaultScope?"移除覆盖":"恢复默认"
                                    fill:"transparent";tint:win.muted
                                    onClicked:{
                                        ai.resetAiProfile(scopeCard.isVaultScope?"vault":"global")
                                        win.notify(scopeCard.isVaultScope?"已移除当前库覆盖，恢复使用全局配置":"已恢复默认调参配置")
                                    }}
                            }
                            Option{
                                text:"为当前笔记库启用独立覆盖（仅修改本库，不影响其他库）"
                                checked:ai.hasVaultProfileOverride
                                onApplied:ai.setVaultProfileOverrideEnabled(checked)
                            }
                            LineText{
                                width:parent.width;font.pixelSize:11;color:win.muted
                                text:"平时在聊天里说「以后少贴双链」「记住先讲直觉再推公式」会自动弹出确认条更新此处；说「字太大」「太亮」会直接给出实时调节条。"
                            }
                        }
                    }
                    // Skill-like Personality Presets
                    Column{
                        width:parent.width;spacing:8
                        Heading{text:"性格模板（Skill 预设）";font.pixelSize:14}
                        Flow{
                            width:parent.width;spacing:8
                            Repeater{
                                model:ai.personalityPresets||[]
                                Rectangle{
                                    id:psCard
                                    readonly property bool active:String(ai.effectiveProfile?.presetId||"")===String(modelData.id||"")
                                    width:Math.max(176,Math.floor((parent.width-16)/3))
                                    implicitHeight:psCol.implicitHeight+18;height:implicitHeight;radius:9
                                    color:active?Qt.alpha(win.accent,win.dark?0.20:0.11):win.tools
                                    border.width:active?1.5:1
                                    border.color:active?win.accent:win.line
                                    Column{
                                        id:psCol;x:12;y:9;width:parent.width-24;spacing:4
                                        RowLayout{
                                            width:parent.width
                                            Text{Layout.fillWidth:true;text:String(modelData.name||"");font.pixelSize:13;font.bold:true;color:psCard.active?win.accent:win.ink;textFormat:Text.PlainText}
                                            Text{visible:psCard.active;text:"✓";font.pixelSize:12;font.bold:true;color:win.accent}
                                        }
                                        Text{width:parent.width;wrapMode:Text.Wrap;font.pixelSize:11;color:win.muted;text:String(modelData.tagline||"");textFormat:Text.PlainText}
                                        Text{width:parent.width;font.pixelSize:10;color:win.graphite;textFormat:Text.PlainText
                                            text:"T="+Number(modelData.temperature).toFixed(2)+" · 门槛 "+Number(modelData.ragCosineThreshold).toFixed(2)+" · K="+modelData.ragTopK}
                                    }
                                    MouseArea{
                                        anchors.fill:parent;cursorShape:Qt.PointingHandCursor
                                        onClicked:{
                                            ai.applyPersonalityPreset(modelData.id,"auto")
                                            win.notify("已切换性格模板「"+modelData.name+"」")
                                        }
                                    }
                                }
                            }
                        }
                    }
                    Divider{}
                    // Professional Engine & RAG Tuning
                    Column{
                        width:parent.width;spacing:14
                        Heading{text:"专业调参台";font.pixelSize:14}
                        RangeCard{label:"创造性温度 Temperature（越低越严谨，越高越发散；JSON 过滤始终锁 0.0）";option:"aiTemp"
                            current:Number(ai.effectiveProfile?.temperature!==undefined?ai.effectiveProfile.temperature:0.35)
                            minimum:0;maximum:0.9;step:0.05;normal:0.35
                            choices:[[0.15,"严谨 0.15"],[0.25,"工程 0.25"],[0.35,"均衡 0.35"],[0.55,"活跃 0.55"],[0.80,"发散 0.80"]]
                            onChosen:n=>ai.applyProfilePatch({temperature:n,presetId:"custom"},"auto")}
                        RangeCard{label:"向量相似度门槛 Cosine（越高越宁缺毋滥，彻底减少硬扯无关笔记）";option:"aiCos"
                            current:Number(ai.effectiveProfile?.ragCosineThreshold!==undefined?ai.effectiveProfile.ragCosineThreshold:0.56)
                            minimum:0.40;maximum:0.75;step:0.02;normal:0.56
                            choices:[[0.46,"宽松 0.46"],[0.52,"偏松 0.52"],[0.56,"标准 0.56"],[0.62,"严格 0.62"],[0.70,"极严 0.70"]]
                            onChosen:n=>ai.applyProfilePatch({ragCosineThreshold:n,presetId:"custom"},"auto")}
                        RangeCard{label:"RAG 召回上限 Top-K（设为 0 则纯通识回答，不翻阅笔记库）";option:"aiTopK"
                            current:Number(ai.effectiveProfile?.ragTopK!==undefined?ai.effectiveProfile.ragTopK:4)
                            minimum:0;maximum:8;step:1;normal:4
                            choices:[[0,"关闭 0"],[2,"精简 2"],[4,"标准 4"],[6,"丰富 6"],[8,"最大 8"]]
                            onChosen:n=>ai.applyProfilePatch({ragTopK:Math.round(n),presetId:"custom"},"auto")}

                        Column{width:parent.width;spacing:6
                            LineText{font.pixelSize:12;color:win.muted;text:"双链引用克制度"}
                            Flow{width:parent.width;spacing:6
                                Repeater{model:[["off","关闭"],["restrained","仅关键处（推荐）"],["active","积极关联"]]
                                    Tool{size:12;height:28;inset:10;steady:true;text:modelData[1]
                                        readonly property bool sel:String(ai.effectiveProfile?.wikiLinkPolicy||"restrained")===modelData[0]
                                        fill:sel?Qt.alpha(win.accent,win.dark?0.22:0.13):win.soft
                                        tint:sel?win.accent:win.ink
                                        onClicked:ai.applyProfilePatch({wikiLinkPolicy:modelData[0],presetId:"custom"},"auto")}
                                }
                            }
                        }
                        Column{width:parent.width;spacing:6
                            LineText{font.pixelSize:12;color:win.muted;text:"PDF 原文标号密度（悬停金色 ①②③）"}
                            Flow{width:parent.width;spacing:6
                                Repeater{model:[["off","关闭"],["core","仅核心 1–3 处（推荐）"],["detailed","详细标注（最多 6 处）"]]
                                    Tool{size:12;height:28;inset:10;steady:true;text:modelData[1]
                                        readonly property bool sel:String(ai.effectiveProfile?.pdfCitePolicy||"core")===modelData[0]
                                        fill:sel?Qt.alpha(win.accent,win.dark?0.22:0.13):win.soft
                                        tint:sel?win.accent:win.ink
                                        onClicked:ai.applyProfilePatch({pdfCitePolicy:modelData[0],presetId:"custom"},"auto")}
                                }
                            }
                        }
                        Column{width:parent.width;spacing:6
                            LineText{font.pixelSize:12;color:win.muted;text:"默认回答篇幅"}
                            Flow{width:parent.width;spacing:6
                                Repeater{model:[["concise","精炼要点"],["balanced","适中"],["deep","深度推导"]]
                                    Tool{size:12;height:28;inset:10;steady:true;text:modelData[1]
                                        readonly property bool sel:String(ai.effectiveProfile?.verbosity||"balanced")===modelData[0]
                                        fill:sel?Qt.alpha(win.accent,win.dark?0.22:0.13):win.soft
                                        tint:sel?win.accent:win.ink
                                        onClicked:ai.applyProfilePatch({verbosity:modelData[0],presetId:"custom"},"auto")}
                                }
                            }
                        }
                        Column{width:parent.width;spacing:6
                            LineText{font.pixelSize:12;color:win.muted;text:"默认语言策略"}
                            Flow{width:parent.width;spacing:6
                                Repeater{model:[["mirror","自动镜像笔记"],["zh_en_terms","中文讲解 + 英文术语"],["en_only","全英文"]]
                                    Tool{size:12;height:28;inset:10;steady:true;text:modelData[1]
                                        readonly property bool sel:String(ai.effectiveProfile?.languagePolicy||"mirror")===modelData[0]
                                        fill:sel?Qt.alpha(win.accent,win.dark?0.22:0.13):win.soft
                                        tint:sel?win.accent:win.ink
                                        onClicked:ai.applyProfilePatch({languagePolicy:modelData[0],presetId:"custom"},"auto")}
                                }
                            }
                        }
                    }
                    Divider{}
                    // Long-term Custom Rules
                    Column{
                        width:parent.width;spacing:8
                        Heading{text:"长期个人准则";font.pixelSize:14}
                        LineText{width:parent.width;font.pixelSize:11;color:win.muted;text:"会随 System 前缀注入每次对话；可手动维护，也可在聊天里自然告诉 AI 后点击确认条沉淀于此。"}
                        Column{
                            width:parent.width;spacing:5
                            Repeater{
                                model:win.toArray(ai.effectiveProfile?.customRules)
                                Rectangle{
                                    width:parent.width;radius:7;color:win.tools;border.width:1;border.color:win.line
                                    implicitHeight:ruleRow.implicitHeight+10;height:implicitHeight
                                    RowLayout{
                                        id:ruleRow;x:10;y:5;width:parent.width-16;spacing:8
                                        Text{Layout.fillWidth:true;wrapMode:Text.Wrap;font.pixelSize:12;color:win.ink;text:"• "+String(modelData);textFormat:Text.PlainText}
                                        Tool{width:24;height:24;inset:4;steady:true;text:"×";tint:win.muted;hint:"删除此准则"
                                            onClicked:ai.applyProfilePatch({removeRules:[String(modelData)],presetId:"custom"},"auto")}
                                    }
                                }
                            }
                        }
                        RowLayout{
                            width:parent.width;spacing:6
                            InkField{
                                id:newRuleField;Layout.fillWidth:true;font.pixelSize:12
                                placeholderText:"新增准则，例如：推导前先给物理直觉，不跳过单位换算"
                                onAccepted:{
                                    const t=text.trim()
                                    if(!t)return
                                    text=""
                                    ai.applyProfilePatch({addRules:[t],presetId:"custom"},"auto")
                                }
                            }
                            Tool{
                                height:30;size:12;inset:12;steady:true;text:"添加"
                                fill:win.accent;tint:"#ffffff"
                                enabled:newRuleField.text.trim().length>0
                                onClicked:{
                                    const t=newRuleField.text.trim()
                                    newRuleField.text=""
                                    ai.applyProfilePatch({addRules:[t],presetId:"custom"},"auto")
                                }
                            }
                        }
                    }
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
                                    Tool{
                                        visible:!testing&&ai.isFeatureEnabled("template_wizard")
                                        height:26;size:11;inset:8;steady:true
                                        text:"✦ 拷问优化"
                                        fill:Qt.alpha(win.accent,win.dark?0.18:0.11);tint:win.accent
                                        hint:"基于真实碎片使用统计，逐轮拷问并原地升级此模板"
                                        onClicked:win.openTemplateWizard(index)
                                    }
                                    Tool{objectName:"removeSheetTemplate"+index;symbol:"trash";hint:"删除模板";tint:win.muted;onClicked:settingsPage.removeTemplate(index)}
                                }
                                InkField{objectName:"sheetTemplateSheets"+index;Layout.fillWidth:true;width:parent.width;placeholderText:"Sheet 名称，用逗号分隔，例如：定义，特征，原理，例题";text:(modelData.sheets||[]).join("，")
                                    onTextEdited:settingsPage.updateTemplate(index,{sheets:text.split(/[,，、]/).map(s=>s.trim()).filter(Boolean)})
                                    onEditingFinished:settingsPage.updateTemplate(index,{sheets:text.split(/[,，、]/).map(s=>s.trim()).filter(Boolean)})}
                                InkField{width:parent.width;font.pixelSize:12
                                    placeholderText:"可选 · AI 风格/学科背景（如：硬件向，保留英文术语，公式用 $...$）"
                                    text:modelData.persona||""
                                    onEditingFinished:settingsPage.updateTemplate(index,{persona:text.trim()})}
                                Column{
                                    property bool showSlots:false
                                    width:parent.width;spacing:5
                                    Tool{size:11;height:22;inset:6;tint:win.accent
                                        text:parent.showSlots?"▾ 收起槽位 AI 指令":"▸ 配置各槽位 AI 指令（可选）"
                                        onClicked:parent.showSlots=!parent.showSlots}
                                    Repeater{
                                        model:parent.showSlots?(modelData.sheets||[]):[]
                                        RowLayout{
                                            width:parent.width;spacing:6
                                            Text{Layout.preferredWidth:82;elide:Text.ElideRight;font.pixelSize:11;color:win.muted;text:modelData;textFormat:Text.PlainText}
                                            InkField{Layout.fillWidth:true;font.pixelSize:11
                                                placeholderText:"对该槽位的补充要求（留空则自动模仿历史范例）"
                                                text:(templates[index]?.slotPrompts||{})[modelData]||""
                                                onEditingFinished:settingsPage.updateTemplateSlotPrompt(index,modelData,text)}
                                        }
                                    }
                                }
                            }
                        }
                    }
                    LineText{visible:!settingsPage.templates.length;width:parent.width;color:win.muted;text:"还没有模板。点击下方按钮新建。"}
                    Row{spacing:8
                        Tool{objectName:"addSheetTemplate";symbol:"plus";text:"新建模板";tint:win.accent;fill:win.hover;onClicked:settingsPage.addTemplate()}
                        Tool{
                            visible:!testing&&((ai.featureCatalog||[]).length>=0&&ai.isFeatureEnabled("template_wizard"))
                            steady:true;size:12;height:30;inset:11
                            text:"✦ AI 拷问 / 共建模板（Grill-Me）"
                            fill:Qt.alpha(win.accent,win.dark?0.18:0.11);tint:win.accent
                            onClicked:win.openTemplateWizard(-1)
                        }
                    }
                    Connections{
                        target:typeof templateWizard!=="undefined"?templateWizard:null
                        function onTemplateAccepted(tpl){settingsPage.templates=win.readSheetTemplates()}
                    }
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
                    Row{visible:!testing;spacing:8
                        Tool{text:"打开交互式使用教程";fill:Qt.alpha(win.accent,win.dark?0.18:0.1);tint:win.accent;onClicked:{settingsPage.close();win.openInteractiveTutorial(false)}}
                        Tool{text:"重置教程库并重看";onClicked:{settingsPage.close();win.openInteractiveTutorial(true)}}
                    }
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
                    Heading{objectName:"noticeHeading";text:"嵌念 · Tessera  v"+services.appVersion}
                    LineText{width:parent.width;color:win.muted;text:(services.installed?"Windows x64    标准安装版":"Windows x64    便携免安装版")+(services.worker?"    含离线公式识别":"")}
                    LineText{width:parent.width;text:"本软件本体代码采用 GNU AGPLv3 与商业双重许可，涵盖完整本地离线核心与全部 BYOK（用户自填 Key）AI 工作流。历史 v0.7.0 及以前代码适用原 MIT 许可。"}
                    LineText{width:parent.width;text:"本程序动态链接未修改的 Qt 6.8.3，使用 GNU LGPL 第 3 版授权。你可以替换兼容的 Qt 库，也可以为调试修改后的库进行逆向工程；对应源码获取、构建与替换说明见下方 Qt/SOURCE.txt。"}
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
                    Heading{text:"嵌念 · Tessera  v"+services.appVersion+"    Windows x64"}
                    LineText{width:parent.width;color:win.muted
                        text:services.installed?"标准安装版 · 支持后台下载、SHA-256 校验与一键静默安装升级。"
                            :(services.localTest?"本地测试通道 · 可手动检查并原地升级，自动保留 profile 与笔记库。"
                            :"便携免安装版 · 支持在线下载、SHA-256 校验与保留数据原地升级。")}
                    Option{text:"启动时自动检查更新";checked:prefs.releasesAtStartup;onApplied:prefs.releasesAtStartup=checked}
                    Option{text:"发现新版本后自动静默下载";checked:prefs.autoDownloadUpdate;onApplied:prefs.autoDownloadUpdate=checked}
                    Option{text:"包含预发布版本（内测通道）";checked:prefs.preRelease;onApplied:prefs.preRelease=checked}
                    InkField{width:parent.width;placeholderText:"可选的 HTTPS 加速镜像前缀（如 https://gh-proxy.com）";text:prefs.mirror;onTextEdited:prefs.mirror=text.trim()}
                    Flow{width:parent.width;spacing:6
                        Tool{text:"检查更新";enabled:!services.busy;fill:win.hover;onClicked:services.check(prefs.preRelease,prefs.mirror)}
                        Tool{visible:services.canAutoUpdate&&services.updateState!=="ready"&&services.updateState!=="downloading"&&!services.busy
                            text:"下载更新 v"+(services.info.version||"");fill:win.accent;tint:"#ffffff"
                            onClicked:services.downloadUpdate(prefs.mirror)}
                        Tool{visible:services.busy&&services.updateState==="downloading"
                            text:"停止下载";onClicked:services.cancel()}
                        Tool{visible:services.updateState==="ready"
                            text:"立即重启并安装 v"+(services.info.version||"");fill:win.accent;tint:"#ffffff"
                            onClicked:services.installDownloadedUpdate()}
                        Tool{visible:!!services.info.releaseUrl;text:"查看发布页";onClicked:Qt.openUrlExternally(services.info.releaseUrl)}
                    }
                    Rectangle{
                        visible:services.updateState==="downloading"||services.updateState==="verifying"||services.updateState==="ready"
                        width:parent.width;height:6;radius:3;color:win.hover
                        Rectangle{
                            height:parent.height;radius:3
                            width:parent.width*Math.max(0,Math.min(1,services.updatePercent))
                            color:services.updateState==="ready"?"#10b981":win.accent
                        }
                    }
                    LineText{visible:services.updateStatus.length>0;width:parent.width;font.pixelSize:12;color:services.updateState==="error"?"#ef4444":win.muted;text:services.updateStatus}
                    LineText{width:parent.width;text:services.release+(services.checkedAt?"    "+services.checkedAt:"")}
                    LineText{visible:(services.info.releaseNotes||"").length>0;width:parent.width;text:services.info.releaseNotes||""}
                    Divider{}
                    Heading{Accessible.role:Accessible.StaticText;Accessible.name:text;text:"意见箱接收地址（可选）"}
                    LineText{width:parent.width;color:win.muted;font.pixelSize:12;text:"填入飞书 / 钉钉 / Discord Webhook 或 Formspree HTTPS 链接后，意见箱可一键直发；留空则自动使用 GitHub Issue（截屏自动入剪贴板）。"}
                    InkField{width:parent.width;placeholderText:"https://open.feishu.cn/open-apis/bot/v2/hook/...";text:services.feedbackEndpoint;onEditingFinished:services.feedbackEndpoint=text.trim()}
                    Divider{}
                    Heading{Accessible.role:Accessible.StaticText;Accessible.name:text;text:"版本更新日志"}
                    LineText{width:parent.width;text:services.changelog;lineHeight:1.45}
                }
                LineText{visible:settingsPage.tab===6;width:parent.width;lineHeight:1.8
                    text:"F11    当前窗口进入或退出全屏\nCtrl+Shift+P    独立阅读或放回工作台\nCtrl+K    搜索文库\nCtrl+N    新建碎片\nCtrl+S    写回保存（不关闭）\nCtrl+Z / Ctrl+Y    撤销与重做\nCtrl+Shift+L    学习伴侣\nCtrl+,    偏好设置\nCtrl+F    搜索 PDF\nCtrl+Enter    摘录选区\nShift 拖动    临时按图表裁切或精确选字\nCtrl+滚轮    围绕指针缩放\n[[    双链引用，弹出左侧选行面板；Enter 关联碎片，Tab 展开选行\n\"\"\" 或 :::    插入代码块 / 推导块；Tab 缩进或切换推导原因，Ctrl+Enter 退出块\n**缩略    标题末尾添加别名；标题可直接写 [[双链]] 关联\nF2    编辑已选碎片\nAlt+Enter    查看详情\nCtrl+Shift+F    筛选与复习\nEsc    取消当前操作"}
            }
        }
    }
    }
}
