-- 019: Okunuş sözlüğünde marka adları yazıldığı gibi, Türkçe seslerle.
-- İlk sürümdeki bazı başlangıç kayıtları İngilizce söylenişi ya da İngilizce harf adlarını taklit ediyordu. Kullanıcı
-- markaların yazıldığı gibi okunmasını istedi; bu kayıtlar Türkçe okumayla yazılır. Yalnızca yönetim panelinden
-- değiştirilmemiş başlangıç kaydı güncellenir (is_seed ve eski okunuş aynıysa); panelde girilmiş okunuş korunur.
-- Almanca ve İtalyanca adların yerleşik okunuşları (Doyç, Fent, Ştayr, Lamborgini …) ve Türkçe harf adları (Me Fe)
-- İngilizce taklidi olmadığı için değişmez.
UPDATE ai_pronunciations AS p
   SET say = v.new_say, updated_at = NOW()
  FROM (VALUES
        ('NEW HOLLAND', 'Nyu Holland', 'Nev Holland'),
        ('JOHN DEERE', 'Con Dir', 'Jon Dere'),
        ('CASE IH', 'Keys Ay Eyç', 'Kase ı he'),
        ('McCORMICK', 'Mek Kormik', 'Mak Kormik'),
        ('LS TRAKTÖR', 'El Es Traktör', 'Le Se Traktör'),
        ('IH', 'Ay Eyç', 'ı he')
       ) AS v(term, old_say, new_say)
 WHERE lower(p.term) = lower(v.term)
   AND p.is_seed = true
   AND p.say = v.old_say;
