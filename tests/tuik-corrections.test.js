'use strict';
// Yüklenmiş ayı düzeltme: girilen değerlerin doğrulanması (src/lib/tuik-corrections.js). Veritabanı gerekmez.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const T = require('../src/lib/tuik-monthly');
const TC = require('../src/lib/tuik-corrections');

const NOW = new Date('2026-12-12T12:00:00Z');
const catalog = T.buildCatalog({
    teknik: [
        { marka: 'BAŞAK', model: '2075 BK', tuik_model_adi: '2075 BK (KABİNLİ, 4WD)', motor_gucu_hp: '72' },
        { marka: 'BAŞAK', model: '2080 BB', tuik_model_adi: '2080 BB (ÇERÇEVELİ, 4WD)', motor_gucu_hp: '80' },
        { marka: 'TÜMOSAN', model: '6055', tuik_model_adi: '6055 (4WD,ROLL-BAR)', motor_gucu_hp: '55' },
        { marka: 'DEUTZ', model: '5125', tuik_model_adi: '5125 E', motor_gucu_hp: '125' }
    ],
    historyBrands: ['BAŞAK', 'TÜMOSAN', 'DEUTZ']
});
const ROW = {
    id: 1, sehir_kodu: 1, sehir_adi: 'ADANA', marka: 'BAŞAK', tuik_model_adi: '2075 BK (KABİNLİ, 4WD)',
    model_yili: 2021, motor_hacmi_cc: '3142', renk: 'KIRMIZI', satis_adet: 3
};
const check = changes => TC.validateChanges(catalog, ROW, changes, NOW);
const fails = (changes, status, re) => assert.throws(() => check(changes), e => e.status === status && (!re || re.test(e.message)));

describe('TÜİK düzeltme doğrulaması', () => {
    it('il listesi 81 ili plaka sırasıyla verir', () => {
        const list = T.provinceList();
        assert.equal(list.length, 81);
        assert.deepEqual(list.slice(0, 2), [{ code: 1, name: 'ADANA' }, { code: 2, name: 'ADIYAMAN' }]);
        assert.equal(list[80].code, 81);
    });

    it('yalnızca gerçekten değişen alanları döner; il adı koddan gelir', () => {
        assert.deepEqual(check({ sehir_kodu: '06', satis_adet: '5', renk: 'kırmızı' }), { sehir_kodu: 6, sehir_adi: 'ANKARA', satis_adet: 5 });
        assert.deepEqual(check({ model_yili: '2020', motor_hacmi_cc: '3142,0' }), { model_yili: 2020 });
        assert.deepEqual(check({ model_yili: '' }), { model_yili: null });
    });

    it('marka ve tip katalogla eşleşmeli; büyük/küçük harf ve yazım farkı tolere edilir', () => {
        assert.deepEqual(check({ marka: 'deutz', tuik_model_adi: '5125 e' }), { marka: 'DEUTZ', tuik_model_adi: '5125 E' });
        assert.deepEqual(check({ tuik_model_adi: '2080 bb (çerçeveli, 4wd)' }), { tuik_model_adi: '2080 BB (ÇERÇEVELİ, 4WD)' });
        fails({ marka: 'OLMAYAN' }, 400, /tanınmıyor/);
        fails({ marka: 'DEUTZ' }, 400, /DEUTZ kataloğunda yok/);
        assert.throws(() => check({ tuik_model_adi: '2075 BK (KABİNLİ, 4WD) XL' }), e => e.status === 400 && Array.isArray(e.suggestions) && e.suggestions.includes('2075 BK (KABİNLİ, 4WD)'));
    });

    it('geçersiz değerler ve değişikliksiz istek reddedilir', () => {
        fails({ sehir_kodu: '99' }, 400);
        fails({ satis_adet: '0' }, 400, /Kaldır/);
        fails({ satis_adet: '2,5' }, 400);
        fails({ satis_adet: '100001' }, 400);
        fails({ model_yili: '1900' }, 400);
        fails({ model_yili: '2030' }, 400);
        fails({ motor_hacmi_cc: 'abc' }, 400);
        fails({ satis_adet: 3 }, 400, /Değişiklik yok/);
        fails({ tescil_ay: 5 }, 400, /düzeltilemez/);
        fails(null, 400);
    });
});
