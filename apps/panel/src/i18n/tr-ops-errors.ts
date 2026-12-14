import type { Message } from './messages';

export const trOpsErrors = {
  'error.STREAM_LIMIT':
    'Eşzamanlı canlı akış sınırına ulaşıldı. Ekran 15 saniyede bir yedek yenileme yapıyor.',
  'error.METHOD_NOT_ALLOWED': 'Bu istek yöntemi bu uçta desteklenmiyor.',
  'error.CALLS_DISABLED': 'Bu servis noktasında çağrı özelliği kapalı.',
  'error.INVALID_TRANSITION': 'Kayıt bulunduğu durumdan bu işleme geçemez.',
  'error.ROOM_CHARGE': 'Oda hesabı turu kasadan elle tahsil edilemez.',
  'error.AMOUNT_MISMATCH': 'Tahsilat tutarı turun kalan borcuna eşit olmalıdır.',
  'error.NOTHING_DUE': 'Bu turun ödenecek borcu kalmadı.',
  'error.PAYMENT_IN_PROGRESS':
    'Bu tur için süren bir çevrim içi ödeme var. Sonucunu bekleyin ya da zorlayarak kaydedin.',
  'error.ALREADY_VOIDED': 'Bu kalem zaten iptal edilmiş.',
  'error.VISIT_BUSY': 'Bekleyen tur veya tamamlanmamış fiş varken adisyon kapatılamaz.',
  'error.VISIT_CLOSED': 'Bu adisyon zaten kapalı.',
  'error.VISIT_OPEN': 'Bu servis noktasında zaten açık bir adisyon var.',
  'error.NAME_TAKEN': 'Bu şubede aynı adda etkin bir istasyon zaten var.',
  'error.STATION_LIMIT': 'Şube başına en fazla 20 etkin istasyon tanımlanabilir.',
  'error.STATION_ROUTED': 'Bu istasyona bağlı yönlendirme kuralı varken arşivlenemez.',
  'error.STATION_BUSY': 'İstasyonda tamamlanmamış fiş varken arşivlenemez.',
  'error.DEFAULT_ROUTE': 'Şubenin varsayılan istasyon yönlendirmesi silinemez.',
  'error.REASON_REQUIRED': 'Bu işlem için neden yazmanız zorunludur.',
  'error.REASON_TOO_LONG': 'Neden metni en fazla 200 karakter olabilir.',
  'error.INVALID_REFERENCE': 'Referans en az 1, en fazla 64 karakter olmalıdır.',
  'error.INVALID_METHOD': 'Geçersiz tahsilat yöntemi seçildi.',
  'error.VERSION_REQUIRED': 'Sürüm bilgisi eksik. Sayfayı yenileyip yeniden deneyin.',
} as const satisfies Readonly<Record<string, Message>>;
