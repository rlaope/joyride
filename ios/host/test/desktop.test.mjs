import {test} from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {PassThrough} from 'node:stream';
import {main} from '../src/cli.mjs';
import {MacDevice} from '../src/mac.mjs';
import {createDispatch} from '../src/device.mjs';
import {ffmpegArgs} from '../src/video.mjs';
import {mirror} from '../src/preview.mjs';
import {createServer} from 'node:http';

function harness(approve = true) {
  const events = [], device = {size:{width:800, height:600}};
  const monitor = {
    confirm:async text => { events.push(['review',text]); return approve; },
    pointer:(...args) => events.push(['cursor', ...args]),
    status() {}, transcript() {}, start:() => events.push('started'), close:() => events.push('closed'),
  };
  return {events, options:{
    signals:new EventEmitter(), credentials:async () => ({}), out() {}, err() {},
    fetch:async () => { events.push('WDA'); return Response.json({value:{ready:true}}); },
    makeMac:() => device, makeDevice:() => device,
    preview:async ({mac}) => { events.push(mac ? 'Mac' : 'iPhone'); return monitor; },
    listen:async ({onPartial}) => { onPartial('unconfirmed'); return 'Open Calculator'; },
    run:async ({task,video,device}) => {
      events.push([task,video]);
      device.onPointer(400,150,true);
      return {ok:true};
    },
  }};
}

test('Mac dictation confirms only the final task before capture, bypassing WDA', async () => {
  const {events,options} = harness();
  assert.equal(await main(['--mac','--voice'],options),0);
  assert.deepEqual(events,['Mac',['review','Open Calculator'],'started',['Open Calculator',{mac:true}],
    ['cursor',0.5,0.25,true],'closed']);
});

test('declining a typed Mac task or either voice task never starts a session', async () => {
  for (const argv of [['--mac','--task','test'],['--mac','--voice'],['--voice']]) {
    const {events,options} = harness(false);
    assert.equal(await main(argv,options),1);
    assert.equal(events.includes('started'), false);
    assert.equal(events.at(-1),'closed');
  }
});

test('reject ambiguous voice, WDA and Mac selections before opening the mic or preview', async () => {
  for (const argv of [['--voice','--task','a'],['--mac','--sim','A'],['--mac','--udid','A'],
    ['--mac','--wda','http://localhost'],['--mac','--mjpeg','foo']]) {
    const {events,options} = harness();
    assert.equal(await main([...argv,'--voice'], options),1);
    assert.deepEqual(events,[]);
  }
});

test('a simulator swapped during confirmation is refused', async () => {
  const {events,options} = harness();
  let requests = 0;
  options.fetch = async url => url.pathname === '/status' ? Response.json({value:{ready:true}})
    : Response.json({value:{name:++requests === 1 ? 'A' : 'B',isSimulator:true}});
  options.exec = async args => args[1] === 'list'
    ? JSON.stringify({devices:{iOS:[{udid:'one',name:'A',state:'Booted'}]}})
    : '123\t0\tUIKitApplication:com.facebook.WebDriverAgentRunner.xctrunner[1]';
  assert.equal(await main(['--sim','one','--voice'],options),1);
  assert.equal(requests,2);
  assert.equal(events.includes('started'),false);
});

test('Mac AVFoundation input selects the screen without a microphone or WDA', () => {
  const args = ffmpegArgs({mac:true, width:834, height:540, fps:30, encoder:'libx264'});
  assert.equal(args[args.indexOf('-i')+1],'Capture screen 0:none');
  assert.ok(args.includes('avfoundation'));
  assert.ok(!args.includes('mjpeg'));
});

test('desktop dispatch maps input once and distinguishes scrolling from dragging', async () => {
  const events = [];
  const device = new MacDevice();
  device.size = {width:1600,height:1000};
  device.send = async command => events.push(command);
  const dispatch = createDispatch(device, {picture:() => ({width:800,height:500}), inputWindow:() => 3});
  const args = {x:60,y:15,input_window:3};
  assert.equal(await dispatch('skydive_cursor',{...args,input_window:2}),false);
  assert.equal(await dispatch('skydive_cursor',{...args,x:800}),false);
  assert.equal(await dispatch('skydive_cursor',args),true);
  assert.equal(await dispatch('click',args),true);
  const drag = {from_x:60,from_y:15,to_x:60,to_y:35,input_window:3};
  assert.equal(await dispatch('drag',drag),true);
  assert.equal(await dispatch('drag',{...drag,pointer_drag:true}),true);
  assert.deepEqual(events,[
    {op:'move',points:[[120,30]]},{op:'click',points:[[120,30]]},
    {op:'scroll',points:[[120,30]],dx:0,dy:40},
    {op:'drag',points:[[120,30],[120,70]],ms:200},
  ]);
  assert.equal(await device.pressKey('ctrl+a'),true);
  assert.deepEqual(events.at(-1),{op:'key',code:0,command:true,shift:false});
  assert.equal(await device.pressKey('invalid'),false);
});

test('desktop helper stop closes the input channel and rejects pending input', async () => {
  const child = new EventEmitter();
  child.stdin = new PassThrough();
  child.stdout = new PassThrough();
  child.stdin.once('finish', () => child.emit('close'));
  const stops = [];
  const device = new MacDevice({compile:async () => 'test',launch:() => child,onStop:v => stops.push(v)});
  const opening = device.open();
  child.stdout.write('{"width":1200,"height":800}\n');
  assert.deepEqual(await opening,{width:1200,height:800});
  assert.throws(() => device.move(1200,0),/outside/);
  const click = device.tap(123,456);
  child.stdout.write('{"error":"Stopped by Escape"}\n');
  await assert.rejects(click,/Escape/);
  assert.deepEqual(stops,['Stopped by Escape']);
  assert.equal(await device.close(),true);
  await assert.rejects(device.typeText('do not send'),/not running/);
});

test('preview reads JPEG markers split across chunks and drops multipart headers', async t => {
  const http = createServer((req,res) => {
    res.write(Buffer.from('00ff','hex'));
    setTimeout(() => res.end(Buffer.from('d801ffd90a0affd802ffd9','hex')),10);
  });
  await new Promise(resolve => http.listen(0,'127.0.0.1',resolve));
  t.after(() => http.close());
  const frames = [];
  await assert.rejects(mirror('http://127.0.0.1:'+http.address().port,
    ({jpeg}) => frames.push(Buffer.from(jpeg,'base64').toString('hex'))),/stream closed/);
  assert.deepEqual(frames,['ffd801ffd9','ffd802ffd9']);
});
