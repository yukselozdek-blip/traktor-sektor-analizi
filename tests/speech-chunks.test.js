'use strict';
// Akıcı okuma için cevabın parçalara bölünmesi (src/lib/voice-text.js splitSpeechChunks).
const { it } = require('node:test');
const assert = require('node:assert/strict');
const { splitSpeechChunks } = require('../src/lib/voice-text');

it('ilk parça kısa, sonrakiler birkaç cümle; metin kaybolmaz', () => {
    const t = 'Geçen ay en çok satan marka New Holland oldu. Toplam bin iki yüz adet satıldı, bu da yüzde yirmi pay demek. İkinci sırada Türk Fiat var. Üçüncü sırada ise Massey Ferguson bulunuyor ve geçen yıla göre yüzde on büyüdü. İsterseniz il bazında da bakabilirim.';
    const c = splitSpeechChunks(t);
    assert.equal(c[0], 'Geçen ay en çok satan marka New Holland oldu.');
    assert.ok(c.length >= 2);
    assert.ok(c.slice(1).every(x => x.length <= 220));
    assert.equal(c.join(' '), t);
});

it('çok kısa cümleler ilk parçada birleşir; boş metin boş dizi; noktasız metin tek parça', () => {
    assert.deepEqual(splitSpeechChunks('Evet. Tamam. Başka bir şey?'), ['Evet. Tamam. Başka bir şey?']);
    assert.deepEqual(splitSpeechChunks('  '), []);
    assert.deepEqual(splitSpeechChunks(null), []);
    assert.deepEqual(splitSpeechChunks('Noktasız metin'), ['Noktasız metin']);
});

it('en fazla 8 parça olur, fazlası son parçaya eklenir', () => {
    const t = Array.from({ length: 30 }, (_, i) => `Bu ${i + 1}. cümle oldukça uzun bir cümle olarak buraya yazıldı ve okunacak.`).join(' ');
    const c = splitSpeechChunks(t);
    assert.equal(c.length, 8);
    assert.equal(c.join(' '), t);
});
