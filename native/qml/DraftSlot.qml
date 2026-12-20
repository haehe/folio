import QtQuick

QtObject{
    id:slot
    property string mode
    property string token:""
    property string folder:""
    property string doc:""
    property string revision:""
    readonly property bool supported:typeof store.beginDraft==="function"
    function acquire(key,stamp){
        if(!supported||token)return false
        folder=store.folder;doc=win.dataSet.id;revision=stamp||""
        token=store.beginDraft(key||"")
        return !!token
    }
    function keep(data,stamp){
        if(!supported)return
        if(!token&&!acquire("",stamp))return
        if(folder===store.folder&&doc===win.dataSet.id)
            store.saveDraft(token,Object.assign({},data,{doc:doc,mode:mode,revision:revision}))
    }
    function guard(){
        return token?{expectedFolder:folder,expectedDoc:doc,draftToken:token}:{}
    }
    function end(discard){
        if(!token)return true
        let value=token
        if(folder===store.folder&&!store.endDraft(value,discard))return false
        reset()
        return true
    }
    function reset(){token="";folder="";doc="";revision=""}
    property Connections changes:Connections{
        target:store
        function onLibraryChanged(){slot.reset()}
    }
}
