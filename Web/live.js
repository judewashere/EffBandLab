import { createLiveMixer, livePlan } from './engine/live.js';
import { liveResampler } from './engine/live-resample.js';

const modules = new WeakMap();

// This adapter never receives an exported master. It accepts immutable PCM
// plus small control snapshots and returns a position on the audio clock.
export function liveProcessor(createMixer) {
  class Monitor extends AudioWorkletProcessor {
    constructor({processorOptions}) {
      super();
      this.mixer = createMixer(processorOptions.module, sampleRate);
      if (processorOptions.input) this.input = this.mixer.monitor(processorOptions.input);
      this.id = 0;
      this.port.onmessage = ({data}) => {
        if (!this.mixer) return;
        try {
          switch (data.type) {
            case 'pcm': this.mixer.setSource(data.id, data.audio); break;
            case 'filter': this.mixer.setResampler(data.table.inputRate, data.table); break;
            case 'plan': this.mixer.configure(data.plan); break;
            case 'start':
              this.id = data.id;
              this.tick = 0;
              this.mixer.start(data.seconds);
              break;
            case 'stop':
              this.id = 0;
              this.mixer.stop();
              break;
            case 'close':
              this.input?.close();
              this.mixer.dispose();
              this.mixer = null;
              break;
          }
        } catch (error) { this.fail(error); }
      };
    }
    fail(error) {
      this.port.postMessage({error:error?.message || 'Live processing stopped.'});
      this.mixer = null;
    }
    process(inputs, outputs) {
      if (!this.mixer) return false;
      try {
        const out = outputs[0], mixer = this.mixer;
        if (this.input) {
          this.input.process(inputs[0][0],inputs[0][1],out[0],out[1]);
          return true;
        }
        if (!mixer.playing) return true;
        if (this.id && this.tick <= 0) {
          this.port.postMessage({id:this.id, at:mixer.time, when:currentTime});
          this.tick = Math.floor(sampleRate / 8);
        }
        this.tick -= out[0].length;
        if (!mixer.process(out[0], out[1]) && this.id)
          this.port.postMessage({id:this.id, ended:true});
      } catch (error) { this.fail(error); return false; }
      return true;
    }
  }
  registerProcessor('eff-live', Monitor);
}

async function install(context) {
  const url = URL.createObjectURL(new Blob([
    liveResampler.toString(), '\n(', liveProcessor.toString(), ')(', createLiveMixer.toString(), ');'
  ], {type:'text/javascript'}));
  try { await context.audioWorklet.addModule(url); }
  finally { URL.revokeObjectURL(url); }
}

// ScriptProcessor uses the same block engine for hosts without AudioWorklet.
// It can borrow the source arrays and never writes into them.
export async function createLiveOutput(context, module, output, notify, input) {
  let node, mixer, port, closed = false;
  if (context.audioWorklet && globalThis.AudioWorkletNode) {
    try {
      if (!modules.has(context)) modules.set(context, install(context));
      await modules.get(context);
      node = new AudioWorkletNode(context, 'eff-live', {
        numberOfInputs:input ? 1 : 0, numberOfOutputs:1, outputChannelCount:[2],
        processorOptions:{module,input}
      });
      port = node.port;
      port.onmessage = ({data}) => { if (!closed) notify(data); };
      node.onprocessorerror = () => { if (!closed) notify({error:'The live audio thread stopped.'}); };
    } catch {
      // Some WebKit versions have audioWorklet but cannot clone a compiled
      // WebAssembly.Module across the worklet boundary.
      node?.disconnect();
      node = port = null;
    }
  }
  let id = 0, tick = 0, rack;
  if (!port) {
    if (!context.createScriptProcessor) return null;
    mixer = createLiveMixer(module, context.sampleRate);
    if (input) rack = mixer.monitor(input);
    node = context.createScriptProcessor(1024, input ? 2 : 0, 2);
    node.onaudioprocess = ({inputBuffer, outputBuffer, playbackTime}) => {
      if (closed) return;
      try {
        if (rack) return rack.process(inputBuffer.getChannelData(0),inputBuffer.getChannelData(1),
          outputBuffer.getChannelData(0),outputBuffer.getChannelData(1));
        if (!mixer.playing) return;
        if (id && tick <= 0) {
          notify({id, at:mixer.time, when:playbackTime ?? context.currentTime});
          tick = Math.floor(context.sampleRate / 8);
        }
        tick -= outputBuffer.length;
        if (!mixer.process(outputBuffer.getChannelData(0),outputBuffer.getChannelData(1)) && id)
          notify({id, ended:true});
      } catch (error) { notify({error:error.message}); }
    };
  }

  let media = new Map(), counter = 0, filtered = new Set();
  function configure({project, settings, ...options}) {
    const used = new Map();
    const key = track => {
      if (!used.has(track)) used.set(track, media.get(track) ?? ++counter);
      return used.get(track);
    };
    const plan = livePlan(project,settings,context.sampleRate,key,options);
    const rates = new Set(plan.tracks.map(t => t.inputRate));
    for (const rate of rates) {
      if (rate === context.sampleRate || filtered.has(rate)) continue;
      const table = liveResampler(rate, context.sampleRate);
      if (port) port.postMessage({type:'filter',table},[table.weights.buffer]);
      else mixer.setResampler(rate, table);
    }
    for (const [track, key] of used) {
      if (media.has(track)) continue;
      const mono = track.channels === 1 || !track.right || track.left === track.right;
      if (port) {
        // Transfer only private copies. Neither undo nor export loses a view.
        const left = track.left.slice(), right = mono ? left : track.right.slice();
        port.postMessage({type:'pcm', id:key, audio:{left,right}},
          mono ? [left.buffer] : [left.buffer,right.buffer]);
      } else mixer.setSource(key,{left:track.left,right:mono ? track.left : track.right});
    }
    if (port) port.postMessage({type:'plan',plan});
    else mixer.configure(plan);
    media = used;
    filtered = rates;
  }
  node.connect(output);
  return {
    input:input ? node : undefined,
    mode:port ? 'worklet' : 'buffered',
    configure,
    start(seconds, sequence) {
      id = sequence;
      tick = 0;
      if (port) port.postMessage({type:'start',seconds,id});
      else mixer.start(seconds);
    },
    stop() {
      id = 0;
      if (port) port.postMessage({type:'stop'});
      else mixer.stop();
    },
    close() {
      if (closed) return;
      closed = true;
      if (port) {
        port.postMessage({type:'close'});
        port.onmessage = node.onprocessorerror = null;
        port.close();
      } else {
        node.onaudioprocess = null;
        rack?.close();
        mixer.dispose();
      }
      media.clear();
      node.disconnect();
    }
  };
}

export async function createSamplerMonitor(context, model, clip, output, failure) {
  // A keyboard has no transport mute, solo, offset or trim. It uses the
  // source channel's gain, balance and insert snapshot when requested.
  const source = {...(clip || model.project.items[0]), muted:false,solo:false};
  const plan = livePlan({items:[source]},model.settings,context.sampleRate,() => 0);
  const input = {master:plan.master,track:clip ? plan.tracks[0] : null};
  const monitor = await createLiveOutput(context,model.module,output,
    data => { if (data.error) failure(new Error(data.error)); },input);
  if (!monitor) throw new Error('This browser can only monitor the sampler dry.');
  return monitor;
}
