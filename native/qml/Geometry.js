.pragma library

// Port of 5fc6920:src/folio/geometry.ts, in paper units.
function clamp(v,a,b){return Math.max(a,Math.min(v,b))}
function duration(dx,dy){return clamp(153+Math.hypot(dx,dy)*.24,170,235)}
function slot(item,tiles,dy,grip,previous){
    let best=null,cost=Infinity
    for(let t of tiles){
        if(t===item) continue
        const overlap=Math.min(item.x+item.width,t.x+t.width)-Math.max(item.x,t.x)
        if(overlap<.38*Math.min(t.width,item.width))continue
        let edges=t.edges()
        edges.forEach((edge,i)=>{
            let first=i===0,last=i===edges.length-1,mid=!first&&!last
            let sticky=previous&&previous.tile===t&&previous.slot===i
            let distance=first?edge-item.y-item.height:item.y-edge
            let halo=sticky?11:0,inside=mid&&Math.abs(item.y+grip-edge)<22+halo
            let toward=first?dy>0:dy<0
            if(!inside&&(distance>(mid?20:toward?31:12)+halo||distance<-(mid?36:53)-halo))return
            if(!sticky&&distance>16&&Math.abs(dy)<5)return
            let score=Math.min(Math.abs(distance),inside?Math.abs(item.y+grip-edge):Infinity)-(sticky?12:0)
            if(score<cost){
                best={tile:t,slot:i,edge:edge,mid:mid,last:last}
                cost=score
            }
        })
    }
    return best
}
function group(items,knowledge){
    let result=[],groups={}
    for(let p of items){
        if(knowledge&&p.knowledgeStaged)continue
        let k=p.groupId?"g:"+p.groupId:"p:"+p.id
        if(!groups[k]){groups[k]=[];result.push(groups[k])}
        groups[k].push(p)
    }
    return result
}
function place(tiles,w,advanced,scatter){
    const small=w<545
    let bounds={},placed=[],bottom=0,right=0,minX=Infinity,minY=Infinity
    for(let t of tiles){
        let p=t.part,pos=(scatter&&p.scatterPos)||p
        let x=(pos&&pos.x!==undefined&&pos.x!==null)?pos.x:4
        let y=(pos&&pos.y!==undefined&&pos.y!==null)?pos.y:4
        if(!advanced && !p.reference && p.x===p.capture?.x && p.y===p.capture?.y){
            switch(t.rank){
            case 0:x=w*(small?.04:.067);y=w*.059;break
            case 1:x=w-t.width-w*.052;y=small?(bounds[0]||0)+20:w*.143;break
            case 2:x=w*(small?.05:.108);y=Math.max(bounds[0]||0,small?(bounds[1]||0):0)+w*(small?.06:.09);break
            case 3:x=w*(small?.11:.267);y=(bounds[2]||bounds[0]||0)+w*(small?.06:.059);break
            }
        }
        if(!advanced){
            x=clamp(x,4,w-t.width-4);y=Math.max(4,y)
            let hit
            while((hit=placed.find(o=>x<o.x+o.width+6 && o.x<x+t.width+6 && y<o.y+o.height+6 && o.y<y+t.height+6)))y=hit.y+hit.height+20
        }
        t.homeX=advanced?x:Math.max(4,x);t.homeY=advanced?y:Math.max(4,y)
        t.x=t.homeX;t.y=t.homeY
        placed.push(t)
        bounds[t.rank]=t.y+t.height
        bottom=Math.max(bottom,bounds[t.rank]);right=Math.max(right,t.x+t.width)
        minX=Math.min(minX,t.x);minY=Math.min(minY,t.y)
    }
    if(minX===Infinity)minX=0
    if(minY===Infinity)minY=0
    return {minX:minX,minY:minY,bottom:bottom,right:right}
}
