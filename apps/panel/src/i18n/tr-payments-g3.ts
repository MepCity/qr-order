export const trPaymentsG3 = {
  'finding.kind.MISSING_PROVIDER': 'Sağlayıcıda kaydı yok',
  'finding.kind.MISSING_LOCAL': 'Bizde kaydı yok',
  'finding.kind.AMOUNT_MISMATCH': 'Tutar uyuşmazlığı',
  'finding.kind.CURRENCY_MISMATCH': 'Para birimi uyuşmazlığı',
  'finding.kind.STATE_MISMATCH': 'Durum uyuşmazlığı',
  'finding.kind.INVALID_EVENTS': 'Doğrulanamayan bildirimler',
  'finding.kind.REFERENCE_CONFLICT': 'Referans çakışması',
  'finding.kind.REFUND_STUCK': 'Takılan iade',
  'finding.kind.ACCOUNT_UNUSABLE': 'Ödeme hesabı kullanılamıyor',
  'finding.kind.REFUND_UNRESOLVED': 'Sonucu bilinmeyen iade',
  'finding.kind.HOOK_BACKLOG': 'İşlenmemiş bildirim birikti',
  'finding.kind.DUPLICATE_PROVIDER_REF': 'Aynı işleme birden fazla sağlayıcı referansı',
  'finding.kind.PROVIDER_PENDING_STALE': 'Sağlayıcıda uzun süredir bekleyen işlem',
  'finding.kind.RECONCILIATION_GAP': 'Mutabakat yapılamayan gün boşluğu',
  'finding.kind.PROVIDER_DATA_MISSING': 'Sağlayıcı kaydında eksik tutar veya para birimi',
  'finding.kind.PROVIDER_RECHECK_UNRESOLVED': 'Sağlayıcıya geç soruya yanıt alınamadı',
  'finding.resolveGone': 'Bu iade artık çözüm beklemiyor.',

  'finding.closed': 'Kapandı',
  'dayEnd.accountFindingsTitle': 'Ödeme hesabının bulguları',
  'dayEnd.accountFindingsHint':
    'Hiçbir şubeye bağlanamayan bulgular (ör. bizde kaydı olmayan tahsilat, kullanılamayan hesap). Gün ve şube seçiminden bağımsızdır; en yenisi üstte.',
  'dayEnd.accountFindingsEmpty': 'Ödeme hesabına ait bulgu yok.',

  'payments.inProgress': 'Sürüyor',
  'payments.today': 'Bugün',
  'payments.refundPartsTitle': 'İadenin dağılımı',
  'payments.refundPartUnallocated': 'Dağıtılmamış tutar',
  'payments.refundBlocked.NOT_CAPTURED': 'Yalnız tahsil edilmiş ödeme iade edilebilir.',
  'payments.refundBlocked.REFUND_IN_PROGRESS': 'Bu ödemenin bir iadesi sürüyor.',
  'payments.refundBlocked.ACCOUNT_UNAVAILABLE':
    'Ödeme hesabı kullanılamadığı için iade yapılamıyor.',
  'payments.resolveTarget': 'İade: {amount} · {created}',

  'dayEnd.csvDownloading': 'İndiriliyor…',
  'dayEnd.csvInvalid': 'Rapor indirilemedi: sunucu CSV dosyası döndürmedi.',

  'ops.checks.forceSettleTarget': '{point} · {round}: {amount} elle kaydedilecek.',
} as const;
