// AudioWorklet runs on the audio thread. Batch microphone samples for the
// encoder without retaining a second uncompressed copy of the recording.
declare class AudioWorkletProcessor { port:MessagePort }
declare function registerProcessor(name:string,processor:typeof AudioWorkletProcessor):void;

class Microphone extends AudioWorkletProcessor {
  samples=new Float32Array(2048);
  used=0;
  stopped=false;
  paused=false;
  constructor() {
    super();
    this.port.onmessage=({data})=>{
      // Skip paused samples altogether, including in duration and waveform.
      if(data==="pause" || data==="resume") {this.paused=data==="pause";return;}
      if(data!=="stop") return;
      this.stopped=true;
      if(this.used) this.port.postMessage(this.samples.slice(0,this.used));
      this.port.postMessage(null);
    };
  }
  process(inputs:Float32Array[][]) {
    if(this.stopped) return false;
    if(this.paused) return true;
    const mono=inputs[0]?.[0];
    if(!mono) return true;
    for(let i=0;i<mono.length;i++) {
      this.samples[this.used++]=mono[i];
      if(this.used===this.samples.length) {
        this.port.postMessage(this.samples,[this.samples.buffer]);
        this.samples=new Float32Array(2048);
        this.used=0;
      }
    }
    return true;
  }
}
registerProcessor("microphone",Microphone);
