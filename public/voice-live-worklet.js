// Canlı sesli görüşme: mikrofon sesini 16 kHz, 16 bit PCM parçalara çevirir (yaklaşık 50 ms'de bir).
// Ana iş parçacığına { pcm: ArrayBuffer, rms: number } gönderir. AudioWorklet kapsamında çalışır.
class PcmCaptureProcessor extends AudioWorkletProcessor {
    constructor() {
        super();
        this.ratio = sampleRate / 16000;
        this.t = 0;
        this.sum = 0;
        this.cnt = 0;
        this.chunk = new Int16Array(800);
        this.n = 0;
        this.sq = 0;
    }
    process(inputs) {
        const ch = inputs[0] && inputs[0][0];
        if (!ch) return true;
        for (let i = 0; i < ch.length; i++) {
            this.sum += ch[i];
            this.cnt++;
            this.t += 1;
            if (this.t >= this.ratio) {
                this.t -= this.ratio;
                let v = this.sum / this.cnt;
                this.sum = 0;
                this.cnt = 0;
                if (v > 1) v = 1; else if (v < -1) v = -1;
                this.sq += v * v;
                this.chunk[this.n++] = v < 0 ? v * 0x8000 : v * 0x7fff;
                if (this.n === this.chunk.length) {
                    const rms = Math.sqrt(this.sq / this.n);
                    const out = this.chunk.buffer;
                    this.port.postMessage({ pcm: out, rms }, [out]);
                    this.chunk = new Int16Array(800);
                    this.n = 0;
                    this.sq = 0;
                }
            }
        }
        return true;
    }
}
registerProcessor('pcm-capture', PcmCaptureProcessor);
