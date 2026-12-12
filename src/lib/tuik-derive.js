'use strict';
// TÜİK satırından dashboard (sales_data) özniteliklerini türetir. import-tuik.js (tam Excel yüklemesi)
// ve aylık TÜİK içe aktarma (tuik-monthly) aynı kuralları kullanır; iki yol arasında fark oluşmasın diye tek yerde.

function getHpRange(hp) {
    if (!hp) return null;
    if (hp <= 39) return '1-39';
    if (hp <= 49) return '40-49';
    if (hp <= 54) return '50-54';
    if (hp <= 59) return '55-59';
    if (hp <= 69) return '60-69';
    if (hp <= 79) return '70-79';
    if (hp <= 89) return '80-89';
    if (hp <= 99) return '90-99';
    if (hp <= 109) return '100-109';
    if (hp <= 119) return '110-119';
    return '120+';
}

// teknik: { motor_gucu_hp|MotorGucuHP, koruma|Koruma, cekis_tipi|CekisTipi, vites_sayisi|VitesSayisi, kullanim_alani|KullanimAlani }
// Teknik kayıt yoksa eski içe aktarmanın varsayılanları döner.
function deriveSalesAttrs(teknik) {
    if (!teknik) {
        return { hpRange: null, cabinType: 'rollbar', driveType: '4WD', gearConfig: '12+12', category: 'tarla' };
    }
    const pick = (a, b) => (teknik[a] !== undefined ? teknik[a] : teknik[b]);
    const hp = parseFloat(pick('motor_gucu_hp', 'MotorGucuHP'));
    return {
        hpRange: getHpRange(hp),
        cabinType: String(pick('koruma', 'Koruma') || '').toLowerCase().includes('kabin') ? 'kabinli' : 'rollbar',
        driveType: String(pick('cekis_tipi', 'CekisTipi') || '') || '4WD',
        gearConfig: String(pick('vites_sayisi', 'VitesSayisi') || '') || '12+12',
        category: String(pick('kullanim_alani', 'KullanimAlani') || '').toLowerCase().includes('bahçe') ? 'bahce' : 'tarla'
    };
}

module.exports = { getHpRange, deriveSalesAttrs };
