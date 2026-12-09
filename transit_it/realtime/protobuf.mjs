// Selective GTFS-RT decoder for live progress. Adapted from the workspace feed monitor.
// Field numbers follow google/transit gtfs-realtime.proto. Unknown fields are bounds-checked
// and skipped, including extensions; no generated decoder or dynamic code generation is needed.
const header={1:['gtfsRealtimeVersion','s'],2:['incrementality','u'],3:['timestamp','u']};
const trip={1:['tripId','s'],2:['startTime','s'],3:['startDate','s'],4:['scheduleRelationship','u'],5:['routeId','s']};
const descriptor={1:['id','s'],2:['label','s']};
const position={1:['latitude','f'],2:['longitude','f'],3:['bearing','f'],4:['odometer','d'],5:['speed','f']};
const vehicle={1:['trip',trip],2:['position',position],3:['currentStopSequence','u'],4:['currentStatus','u'],5:['timestamp','u'],7:['stopId','s'],8:['vehicle',descriptor]};
const event={1:['delay','i'],2:['time','u']};
const stop={1:['stopSequence','u'],2:['arrival',event],3:['departure',event],4:['stopId','s'],5:['scheduleRelationship','u']};
const update={1:['trip',trip],2:['stopTimeUpdate',stop,true],3:['vehicle',descriptor],4:['timestamp','u'],5:['delay','i']};
const translation={1:['text','s'],2:['language','s']};
const translated={1:['translation',translation,true]};
const alert={7:['effect','u'],10:['headerText',translated]};
const entity={1:['id','s'],2:['isDeleted','b'],3:['tripUpdate',update],4:['vehicle',vehicle],5:['alert',alert]};
const feed={1:['header',header],2:['entity',entity,true]};
const utf8=new TextDecoder('utf-8',{fatal:true});
class Reader {
  constructor(bytes){this.bytes=bytes;this.pos=0;this.view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);}
  number(end){
    let n=0,scale=1;
    for(let i=0;i<10;i++){
      if(this.pos>=end)throw new Error('Truncated protobuf');
      const byte=this.bytes[this.pos++];n+=(byte&127)*scale;
      if(!(byte&128)){if(!Number.isSafeInteger(n))throw new Error('Unsafe protobuf integer');return n;}
      scale*=128;
    }
    throw new Error('Invalid protobuf integer');
  }
  skip(wire,end){
    if(wire===0){for(let i=0;i<10;i++){if(this.pos>=end)throw new Error('Truncated protobuf');if(!(this.bytes[this.pos++]&128))return;}throw new Error('Invalid protobuf');}
    if(wire===1)this.pos+=8;
    else if(wire===2){const length=this.number(end);this.pos+=length;}
    else if(wire===5)this.pos+=4;
    else throw new Error('Unsupported protobuf wire type');
    if(this.pos>end)throw new Error('Truncated protobuf');
  }
}
function message(r,end,schema){
  const obj={};
  while(r.pos<end){
    const tag=r.number(end);if(tag<8 || tag>0xffffffff)throw new Error('Invalid protobuf tag');
    const wire=tag&7,field=schema[tag>>>3];
    if(!field){r.skip(wire,end);continue;}
    // Keep only the first upcoming TU stop. Remaining stop messages are bounds-checked and skipped.
    if(schema===update && (tag>>>3)===2){
      if(wire!==2)throw new Error('Invalid protobuf wire type');
      const size=r.number(end),next=r.pos+size;if(next>end)throw new Error('Truncated protobuf');
      const saved=obj.stopTimeUpdate?.[0],time=saved?.arrival?.time??saved?.departure?.time;
      if(time!=null&&time>=Math.floor(Date.now()/1000)){r.pos=next;continue;}
      const candidate=message(r,next,stop);obj.stopTimeUpdate=[candidate];continue;
    }
    const [key,type,repeated]=field;let value;
    if(type==='u'||type==='b'){
      if(wire!==0)throw new Error('Invalid protobuf wire type');
      value=r.number(end);if(type==='b')value=Boolean(value);
    }else if(type==='i'){
      if(wire!==0)throw new Error('Invalid protobuf wire type');
      let low=0,done=false;for(let i=0;i<10;i++){if(r.pos>=end)throw new Error('Truncated protobuf');const byte=r.bytes[r.pos++];if(i<5)low|=(byte&127)<<(7*i);if(!(byte&128)){done=true;break;}}if(!done)throw new Error('Invalid signed integer');value=low|0;
    }else if(type==='d'){
      if(wire!==1||r.pos+8>end)throw new Error('Invalid protobuf double');value=r.view.getFloat64(r.pos,true);r.pos+=8;
    }else if(type==='f'){
      if(wire!==5||r.pos+4>end)throw new Error('Invalid protobuf float');
      value=r.view.getFloat32(r.pos,true);r.pos+=4;
    }else{
      if(wire!==2)throw new Error('Invalid protobuf wire type');
      const size=r.number(end),next=r.pos+size;if(next>end)throw new Error('Truncated protobuf');
      if(type==='s'){value=utf8.decode(r.bytes.subarray(r.pos,next));r.pos=next;}
      else value=message(r,next,type);
    }
    if(repeated)(obj[key] || (obj[key]=[])).push(value);else obj[key]=value;
  }
  return obj;
}
export function decodeProtobuf(bytes){return message(new Reader(bytes),bytes.byteLength,feed);}
