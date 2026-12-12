'use strict';
// Google Gemini sohbet çağrısı: sahte yanıtlarla (ağ yok, gerçek anahtar yok) düşünme ayarı, çıktı sınırı,
// son turda araç kapatma, boş yanıt sebebi ve güvenlik filtresi davranışı.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { runChat, geminiThinkingConfig, transcribeGemini, ProviderError } = require('../src/lib/ai-providers');

const FAKE = 'test-only-gemini-key-WXYZ4321';
const cfg = { provider: 'gemini', model: 'gemini-2.5-pro', apiKey: FAKE };
const ok = json => ({ ok: true, status: 200, json: async () => json, text: async () => JSON.stringify(json) });
const fail = (status, body) => ({ ok: false, status, text: async () => body });
const recorder = replies => {
    const bodies = [];
    const impl = async (url, init) => { bodies.push({ url, body: JSON.parse(init.body), headers: init.headers }); return replies.shift(); };
    return { bodies, impl };
};
const textReply = (text, extra) => ok(Object.assign({ candidates: [{ finishReason: 'STOP', content: { role: 'model', parts: [{ text }] } }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5, thoughtsTokenCount: 40 } }, extra));
const callReply = question => ok({ candidates: [{ finishReason: 'STOP', content: { role: 'model', parts: [{ functionCall: { name: 'query_app_data', args: { question } }, thoughtSignature: 'sig' }] } }] });
const tool = asked => [{ name: 'query_app_data', description: 'd', parameters: { type: 'object', properties: { question: { type: 'string' } } }, run: async a => { asked.push(a.question); return 'New Holland 1. sırada'; } }];

describe('Gemini sohbet çağrısı (sahte yanıtlar, ağ yok)', () => {
    it('modele göre düşünme ayarı seçilir', () => {
        assert.deepEqual(geminiThinkingConfig('gemini-2.5-pro'), { thinkingBudget: 512 });
        assert.deepEqual(geminiThinkingConfig('gemini-2.5-flash'), { thinkingBudget: 0 });
        assert.deepEqual(geminiThinkingConfig('gemini-2.5-flash-lite'), { thinkingBudget: 0 });
        assert.deepEqual(geminiThinkingConfig('gemini-3-pro-preview'), { thinkingLevel: 'low' });
        assert.deepEqual(geminiThinkingConfig('models/gemini-3.5-flash'), { thinkingLevel: 'low' });
        assert.equal(geminiThinkingConfig('gemini-2.0-flash'), null);
    });

    it('düşünme kısılır ve çıktı sınırı düşünceye yer bırakacak kadar geniştir; düşünce metni sese gitmez', async () => {
        const { bodies, impl } = recorder([ok({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: 'kullanıcı selam veriyor', thought: true }, { text: 'Merhaba, buyurun.' }] } }] })]);
        const r = await runChat(cfg, { system: 's', userText: 'Selam' }, impl);
        assert.equal(r.text, 'Merhaba, buyurun.');
        const gc = bodies[0].body.generationConfig;
        assert.deepEqual(gc.thinkingConfig, { thinkingBudget: 512 });
        assert.ok(gc.maxOutputTokens >= 8000);
        assert.equal(bodies[0].headers['x-goog-api-key'], FAKE);
        assert.ok(!bodies[0].url.includes(FAKE));
    });

    it('araç turu çalışır, düşünce imzası geri gönderilir ve düşünce jetonları kullanıma sayılır', async () => {
        const asked = [];
        const { bodies, impl } = recorder([callReply('2025 en çok satan marka'), textReply('2025 yılında en çok satan marka New Holland oldu.')]);
        const r = await runChat(cfg, { system: 's', userText: 'En çok satan marka?', tools: tool(asked) }, impl);
        assert.equal(r.text, '2025 yılında en çok satan marka New Holland oldu.');
        assert.deepEqual(asked, ['2025 en çok satan marka']);
        assert.ok(r.toolsUsed.has('query_app_data'));
        assert.equal(r.usage.output, 45);
        const contents = bodies[1].body.contents;
        assert.equal(contents[contents.length - 2].parts[0].thoughtSignature, 'sig');
        assert.equal(contents[contents.length - 1].parts[0].functionResponse.name, 'query_app_data');
        assert.equal(bodies[1].body.toolConfig, undefined);
    });

    it('model hep araç isterse son turda araç çağrısı kapatılır ve cevap yazdırılır', async () => {
        const asked = [];
        const replies = [callReply('a'), callReply('b'), callReply('c'), callReply('d'), textReply('Elimdeki bilgiye göre New Holland önde.')];
        const { bodies, impl } = recorder(replies);
        const r = await runChat(cfg, { system: 's', userText: 'Soru', tools: tool(asked) }, impl);
        assert.equal(r.text, 'Elimdeki bilgiye göre New Holland önde.');
        const last = bodies[bodies.length - 1].body;
        assert.deepEqual(last.toolConfig, { functionCallingConfig: { mode: 'NONE' } });
        assert.ok(last.tools[0].functionDeclarations.length === 1);
    });

    it('boş yanıt sebebiyle birlikte bildirilir; güvenlik filtresi "yardımcı olamıyorum"a döner', async () => {
        const empty = recorder([ok({ candidates: [{ finishReason: 'MAX_TOKENS', content: { parts: [{ text: 'düşünce', thought: true }] } }] })]);
        await assert.rejects(runChat(cfg, { system: 's', userText: 'Selam' }, empty.impl), err => {
            assert.ok(err instanceof ProviderError);
            assert.equal(err.status, 502);
            assert.match(err.detail, /finishReason=MAX_TOKENS/);
            return true;
        });
        const blocked = recorder([ok({ promptFeedback: { blockReason: 'SAFETY' }, candidates: [] })]);
        const r = await runChat(cfg, { system: 's', userText: 'x' }, blocked.impl);
        assert.equal(r.refused, true);
        assert.equal(r.text, '');
    });

    it('model düşünme ayarını tanımazsa istek bir kez ayarsız tekrarlanır; başka 400 hatası tekrarlanmaz', async () => {
        const { bodies, impl } = recorder([fail(400, '{"error":{"message":"Unknown name \\"thinkingConfig\\" at generation_config"}}'), textReply('Tamam')]);
        const r = await runChat({ ...cfg, model: 'gemini-3-pro-preview' }, { system: 's', userText: 'Selam' }, impl);
        assert.equal(r.text, 'Tamam');
        assert.equal(bodies.length, 2);
        assert.deepEqual(bodies[0].body.generationConfig.thinkingConfig, { thinkingLevel: 'low' });
        assert.equal(bodies[1].body.generationConfig.thinkingConfig, undefined);

        const other = recorder([fail(400, '{"error":{"message":"API key not valid ' + FAKE + '"}}'), textReply('x')]);
        await assert.rejects(runChat(cfg, { system: 's', userText: 'Selam' }, other.impl), err => err.status === 400 && /API key not valid/.test(err.detail) && !err.detail.includes(FAKE));
        assert.equal(other.bodies.length, 1);
    });

    it('Gemini konuşmayı yazıya çevirir: ses satır içi gider, düşünme kapalı, anahtar adreste değil başlıkta', async () => {
        const r = recorder([textReply(' Geçen ay en çok hangi marka sattı? ')]);
        const text = await transcribeGemini({ key: FAKE }, Buffer.from('OggS-fake'), 'audio/ogg;codecs=opus', 'tr', r.impl);
        assert.equal(text, 'Geçen ay en çok hangi marka sattı?');
        const { url, body, headers } = r.bodies[0];
        assert.ok(/gemini-2\.5-flash:generateContent$/.test(url));
        assert.ok(!url.includes(FAKE));
        assert.equal(headers['x-goog-api-key'], FAKE);
        const inline = body.contents[0].parts[0].inline_data;
        assert.equal(inline.mime_type, 'audio/ogg');
        assert.equal(Buffer.from(inline.data, 'base64').toString(), 'OggS-fake');
        assert.ok(/Turkish/.test(body.contents[0].parts[1].text));
        assert.deepEqual(body.generationConfig.thinkingConfig, { thinkingBudget: 0 });
        await assert.rejects(transcribeGemini({ key: FAKE }, Buffer.alloc(0), 'audio/ogg', 'tr', r.impl), ProviderError);
    });
});
