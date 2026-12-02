import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { setTimeout as pause } from 'node:timers/promises';
import { roundMs } from './local-product.mjs';

// 설치된 브라우저의 캔버스 인코더로 실제 제품 탭의 프레임과 경과 시간을 보존한다.
export class LiveRecording {
  async start(browser) {
    this.product = browser.page;
    this.encoder = await browser.newBlankPage();
    await this.encoder.evaluate(() => {
      const canvas = document.createElement('canvas');
      canvas.width = 1152;
      canvas.height = 800;
      const ctx = canvas.getContext('2d');
      const stream = canvas.captureStream(5);
      const recorder = new MediaRecorder(stream, { mimeType: 'video/webm;codecs=vp8', videoBitsPerSecond: 900000 });
      const chunks = [];
      recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
      window.clip = { canvas, ctx, recorder, stream, chunks };
      recorder.start(1000);
    });
    await this.product.send('Page.bringToFront');
    this.latestFrame = (await this.product.send('Page.captureScreenshot', { format: 'jpeg', quality: 82 })).data;
    this.started = performance.now();
    this.active = true;
    this.frames = 0;
    this.sourceFrames = 0;
    this.onFrame = ({ data, sessionId }) => {
      this.latestFrame = data;
      this.sourceFrames++;
      this.product.send('Page.screencastFrameAck', { sessionId }).catch(error => { this.error = error; });
    };
    this.product.events.on('Page.screencastFrame', this.onFrame);
    await this.product.send('Page.startScreencast', { format: 'jpeg', quality: 82, maxWidth: 1152, maxHeight: 800 });
    this.pump = this.capture().catch(error => { this.error = error; this.active = false; });
  }

  async capture() {
    while (this.active && performance.now() - this.started < 90000) {
      await this.encoder.evaluate(async jpeg => {
        const { canvas, ctx } = window.clip;
        const image = new Image();
        image.src = 'data:image/jpeg;base64,' + jpeg;
        await image.decode();
        const scale = Math.min(canvas.width / image.width, canvas.height / image.height);
        const width = Math.round(image.width * scale), height = Math.round(image.height * scale);
        ctx.fillStyle = '#f5f5f5';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(image, (canvas.width - width) / 2, (canvas.height - height) / 2, width, height);
      }, this.latestFrame);
      this.frames++;
      await pause(350);
    }
  }

  async finish(path) {
    if (this.active) await pause(Math.max(0, 60500 - (performance.now() - this.started)));
    this.active = false;
    await this.pump;
    this.product.events.off('Page.screencastFrame', this.onFrame);
    await this.product.send('Page.stopScreencast');
    if (this.error) throw this.error;
    const data = await this.encoder.evaluate(async () => {
      const { recorder, chunks, stream } = window.clip;
      const stopped = new Promise(resolve => { recorder.onstop = resolve; });
      recorder.stop();
      await stopped;
      for (const track of stream.getTracks()) track.stop();
      const blob = new Blob(chunks, { type: recorder.mimeType });
      const reader = new FileReader();
      const encoded = new Promise((resolve, reject) => { reader.onload = resolve; reader.onerror = reject; });
      reader.readAsDataURL(blob);
      await encoded;
      return reader.result.split(',')[1];
    });
    await writeFile(path, Buffer.from(data, 'base64'));
    const media = await verifyRecording(this.encoder, path);
    assert.ok(this.frames >= 60, '실제 캡처 프레임 ' + this.frames);
    assert.ok(this.sourceFrames >= 10, '제품 화면 캡처 갱신 ' + this.sourceFrames);
    return { file: 'windows-pr42.webm', encodedFrames: this.frames, screenUpdates: this.sourceFrames,
      ...media, codec: 'VP8', audio: false };
  }
}

export async function verifyRecording(page, path) {
  await page.send('Page.bringToFront');
  const encoded = (await readFile(path)).toString('base64');
  await page.evaluate(async data => {
    const video = document.createElement('video');
    document.body.replaceChildren(video);
    video.muted = true;
    video.preload = 'auto';
    const bytes = Uint8Array.from(atob(data), char => char.charCodeAt(0));
    video.src = URL.createObjectURL(new Blob([bytes], { type: 'video/webm' }));
    await video.play();
    video.playbackRate = 16;
  }, encoded);
  const media = await page.waitFor(() => {
    const video = document.querySelector('video');
    if (video.error) throw new Error('WebM 디코딩 오류 ' + video.error.code);
    if (!video.ended) return false;
    return { width: video.videoWidth, height: video.videoHeight, seconds: video.currentTime,
      decodedFrames: video.getVideoPlaybackQuality().totalVideoFrames };
  });
  assert.ok(media.seconds >= 59 && media.seconds <= 90, '끝까지 재생한 길이 ' + media.seconds);
  assert.ok(media.decodedFrames >= 60, '디코드된 영상 프레임 ' + media.decodedFrames);
  return { ...media, seconds: roundMs(media.seconds) };
}
