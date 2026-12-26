import test from "node:test";
import assert from "node:assert/strict";
import { chooseStyleClips } from "../src/clip-selector.js";

test("does not fill requested style with unrelated scenes", () => {
  assert.throws(() => chooseStyleClips({scenes:[{time:10,category:"sad"}],ranking:[{category:"sad"}]},60,120,"romantic"), /No clear romantic moments/);
});
test("returns bounded non-overlapping selected-style clips", () => {
  const scenes=[{time:10,category:"romantic",score:.9},{time:20,category:"sad",score:.99},{time:40,category:"romantic",score:.8},{time:60,category:"fight",score:.99},{time:80,category:"romantic",score:.7},{time:100,category:"romantic",score:.6}];
  const {clips}=chooseStyleClips({scenes},15,120,"romantic");
  assert.ok(clips.length);
  for(const c of clips){assert.ok(c.start>=0);assert.ok(c.duration>=1.5);assert.ok(c.start+c.duration<=120);}
  for(let i=1;i<clips.length;i++) assert.ok(clips[i].start>=clips[i-1].start+clips[i-1].duration+.5);
});
test("returns a shorter-output notice instead of unrelated footage", () => {
  const {clips,notice}=chooseStyleClips({scenes:[10,40,70].map(time=>({time,category:"sad",score:.8}))},60,100,"sad");
  assert.ok(clips.reduce((n,c)=>n+c.duration,0)<60);
  assert.match(notice,/shorter video rather than add unrelated scenes/);
});
test("manual scene corrections outrank raw model scores", () => {
  const {clips}=chooseStyleClips({scenes:[{time:10,category:"comedy",score:.1,manualOverride:true},{time:40,category:"comedy",score:.99},{time:70,category:"sad",score:1}]},8,100,"comedy");
  assert.ok(clips.some((clip) => clip.start <= 10 && clip.start + clip.duration >= 10));
});
test("rejects invalid durations and ignores invalid timestamps", () => {
  assert.throws(()=>chooseStyleClips({scenes:[]},0,100,"fight"),/duration.*invalid/i);
  assert.throws(()=>chooseStyleClips({scenes:[{time:NaN,category:"fight"}]},10,100,"fight"),/No clear fight moments/);
});

test("rejects low-agreement AI candidates but honors manual corrections", () => {
  const scenes = [
    {time:10,category:"romantic",score:.9,validationSupport:.2},
    {time:40,category:"romantic",score:.3,validationSupport:.8},
    {time:70,category:"romantic",score:.1,validationSupport:.1,manualOverride:true}
  ];
  const {clips}=chooseStyleClips({scenes},8,100,"romantic");
  assert.ok(clips.length >= 1);
  assert.ok(clips.every((clip) => clip.start >= 0));
  assert.ok(clips.some((clip) => clip.start >= 64 && clip.start <= 70));
  assert.ok(!clips.some((clip) => clip.start >= 4 && clip.start <= 16));
});

test("uses motion only as a ranking cue for already matching fight scenes", () => {
  const scenes = [
    {time:10,category:"fight",score:.7,motionScore:.05},
    {time:35,category:"fight",score:.7,motionScore:.8},
    {time:60,category:"sad",score:1,motionScore:1}
  ];
  const {clips}=chooseStyleClips({scenes},5,90,"fight");
  assert.ok(clips.some((clip) => clip.start <= 35 && clip.start + clip.duration >= 35));
  assert.ok(!clips.some((clip) => clip.start <= 60 && clip.start + clip.duration >= 60));
});

test("beat snapping preserves clip order, gaps, and video bounds", async () => {
  const { snapClipsToBeats } = await import("../src/clip-selector.js");
  const source = [{start:10,duration:4},{start:20,duration:4},{start:35,duration:4}];
  const result = snapClipsToBeats(source,[9.8,10.2,19.7,20.3,35.2],50);
  assert.equal(result.length,3);
  for (let i=0;i<result.length;i++) {
    assert.ok(result[i].start>=0);
    assert.ok(result[i].start+result[i].duration<=50);
    if(i) assert.ok(result[i].start>=result[i-1].start+result[i-1].duration+0.5);
  }
});
test("beat snapping leaves clips unchanged when no safe nearby beat exists", async () => {
  const { snapClipsToBeats } = await import("../src/clip-selector.js");
  const source = [{start:10,duration:8},{start:18.5,duration:4}];
  const result = snapClipsToBeats(source,[10.2],40);
  assert.equal(result[0].start,10);
});

test("learned corrections are not discarded by the original label validation", () => {
  const {clips}=chooseStyleClips({scenes:[
    {time:12,category:"romantic",score:.2,validationSupport:0,learnedOverride:true},
    {time:42,category:"sad",score:.9,validationSupport:.9}
  ]},5,80,"romantic");
  assert.ok(clips.length);
  assert.ok(clips.some((clip) => clip.start <= 12 && clip.start + clip.duration >= 12));
});
