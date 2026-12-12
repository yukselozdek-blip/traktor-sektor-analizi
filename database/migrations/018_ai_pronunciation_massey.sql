-- 018: Okunuş sözlüğünde MASSEY FERGUSON düzeltmesi.
-- İlk sürümde başlangıç kaydı İngilizce söylenişi taklit ediyordu ("Mesi Fırgısın"). Türkiye'de marka yazıldığı gibi,
-- Türkçe okunur; asistan da öyle söylesin diye kayıt "Masey Ferguson" olur. Yalnızca yönetim panelinden
-- değiştirilmemiş başlangıç kaydı güncellenir; panelden girilmiş bir okunuş olduğu gibi kalır.
UPDATE ai_pronunciations
   SET say = 'Masey Ferguson', updated_at = NOW()
 WHERE lower(term) = lower('MASSEY FERGUSON')
   AND is_seed = true
   AND say = 'Mesi Fırgısın';
