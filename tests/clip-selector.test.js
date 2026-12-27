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


test("aligns montage cut points to nearby music beats without changing source order", async () => {
  const { alignClipDurationsToBeats } = await import("../src/clip-selector.js");
  const source = [{start:10,duration:4},{start:20,duration:4},{start:35,duration:4}];
  const result = alignClipDurationsToBeats(source,[4.2,8.1,12.4],50);
  assert.equal(result.length,3);
  assert.ok(Math.abs(result[0].duration-4.2)<0.001);
  assert.ok(Math.abs(result[0].start-10)<0.001);
  assert.ok(Math.abs(result[1].duration-3.9)<0.001);
  assert.ok(Math.abs(result[1].start-20)<0.001);
  assert.ok(Math.abs(result[2].duration-4.3)<0.001);
  assert.ok(result.every((clip)=>clip.start>=0 && clip.start+clip.duration<=50));
});
test("does not stretch a clip beyond source bounds or below minimum length", async () => {
  const { alignClipDurationsToBeats } = await import("../src/clip-selector.js");
  const source = [{start:38,duration:4}];
  const result = alignClipDurationsToBeats(source,[4.4,3.4],42);
  assert.equal(result[0].duration,4);
});


test("fills 40-second short-form duration from enough matching scenes", () => {
  const scenes = Array.from({length:10}, (_, index) => ({
    time: 15 + index * 20, category: "fight", score: 0.8 - index * 0.01
  }));
  const { clips, notice } = chooseStyleClips({scenes}, 40, 240, "fight");
  const total = clips.reduce((sum, clip) => sum + clip.duration, 0);
  assert.ok(Math.abs(total - 40) < 0.001);
  assert.equal(notice, "");
});

test("fills 50-second short-form duration from enough matching scenes", () => {
  const scenes = Array.from({length:10}, (_, index) => ({
    time: 15 + index * 20, category: "comedy", score: 0.8 - index * 0.01
  }));
  const { clips, notice } = chooseStyleClips({scenes}, 50, 240, "comedy");
  const total = clips.reduce((sum, clip) => sum + clip.duration, 0);
  assert.ok(Math.abs(total - 50) < 0.001);
  assert.equal(notice, "");
});


test("rejects weak unverified style labels instead of treating them as usable footage", () => {
  const scenes = [
    {time:10,category:"sad",score:0.12},
    {time:40,category:"sad",score:0.18}
  ];
  assert.throws(() => chooseStyleClips({scenes}, 10, 90, "sad"), /No clear sad moments/);
});

test("keeps low-score scenes when the user explicitly corrects their category", () => {
  const scenes = [
    {time:10,category:"sad",score:0.08,manualOverride:true},
    {time:40,category:"sad",score:0.12,manualOverride:true}
  ];
  const {clips}=chooseStyleClips({scenes}, 8, 90, "sad");
  assert.ok(clips.length > 0);
});

test("rejects ambiguous automatic emotion labels with a narrow score margin", () => {
  const scenes = [
    {time:10,category:"sad",score:.42,scoreMargin:.006},
    {time:40,category:"sad",score:.38,scoreMargin:.021}
  ];
  const {clips}=chooseStyleClips({scenes},8,90,"sad");
  assert.ok(clips.length > 0);
  assert.ok(!clips.some((clip) => clip.start <= 10 && clip.start + clip.duration >= 10));
  assert.ok(clips.some((clip) => clip.start <= 40 && clip.start + clip.duration >= 40));
});

test("manual corrections override an ambiguous model score margin", () => {
  const scenes = [
    {time:10,category:"romantic",score:.3,scoreMargin:.001,manualOverride:true},
    {time:30,category:"romantic",score:.28,scoreMargin:.002,manualOverride:true}
  ];
  const {clips}=chooseStyleClips({scenes},8,60,"romantic");
  assert.ok(clips.some((clip) => clip.start <= 10 && clip.start + clip.duration >= 10));
  assert.ok(clips.some((clip) => clip.start <= 30 && clip.start + clip.duration >= 30));
});

test("ranks sustained nearby emotion above an isolated equal-confidence moment", () => {
  const scenes = [
    {time:10,category:"sad",score:.7,temporalSupport:0},
    {time:40,category:"sad",score:.7,temporalSupport:1},
    {time:43,category:"sad",score:.7,temporalSupport:1}
  ];
  const {clips}=chooseStyleClips({scenes},5,90,"sad");
  assert.ok(clips.some((clip) => clip.start <= 40 && clip.start + clip.duration >= 40));
  assert.ok(!clips.some((clip) => clip.start <= 10 && clip.start + clip.duration >= 10));
});

test("does not discard a strong isolated emotional moment solely for low temporal support", () => {
  const scenes = [
    {time:10,category:"romantic",score:.95,temporalSupport:0},
    {time:40,category:"romantic",score:.4,temporalSupport:1}
  ];
  const {clips}=chooseStyleClips({scenes},10,90,"romantic");
  assert.ok(clips.some((clip) => clip.start <= 10 && clip.start + clip.duration >= 10));
});

test("rejects a scene when nearby validation's aggregate winner conflicts with selected style", () => {
  const scenes = [
    {time:10,category:"sad",score:.82,scoreMargin:.08,validationSupport:.8,validationCategory:"romantic"},
    {time:40,category:"sad",score:.78,scoreMargin:.07,validationSupport:.8,validationCategory:"sad"},
    {time:70,category:"sad",score:.75,scoreMargin:.06,validationSupport:.8,validationCategory:"sad"}
  ];
  const {clips}=chooseStyleClips({scenes},8,100,"sad");
  assert.ok(!clips.some((clip) => clip.start <= 10 && clip.start + clip.duration >= 10));
  assert.ok(clips.some((clip) => clip.start <= 40 && clip.start + clip.duration >= 40));
});

test("manual correction remains authoritative when temporal validation disagrees", () => {
  const scenes = [
    {time:10,category:"romantic",score:.1,validationSupport:.1,validationCategory:"sad",manualOverride:true},
    {time:35,category:"romantic",score:.1,validationSupport:.1,validationCategory:"sad",manualOverride:true}
  ];
  const {clips}=chooseStyleClips({scenes},8,70,"romantic");
  assert.ok(clips.some((clip) => clip.start <= 10 && clip.start + clip.duration >= 10));
});
