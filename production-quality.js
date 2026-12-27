(function (root, factory) {
  const api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) root.RavveeProductionQuality = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  const labels = {
    passed: "ผ่าน QC",
    failed: "ไม่ผ่าน QC",
    rework: "ส่งแก้ไขงาน"
  };

  function buildQualityHistory(workpieceId, checks) {
    const targetId = String(workpieceId);
    return (Array.isArray(checks) ? checks : [])
      .filter(check => String(check.workpiece_id) === targetId)
      .map((check, index) => {
        const timestamp = check.checked_at ? new Date(check.checked_at) : null;
        const validTimestamp = timestamp && !Number.isNaN(timestamp.getTime());
        return {
          id: check.id == null ? index : check.id,
          result: String(check.result || "unknown"),
          resultLabel: labels[check.result] || "ไม่ทราบผล",
          note: String(check.note || "").trim(),
          checkedAt: validTimestamp ? timestamp.toISOString() : null,
          checkedAtLabel: validTimestamp
            ? new Intl.DateTimeFormat("th-TH", {
                timeZone: "Asia/Bangkok",
                dateStyle: "medium",
                timeStyle: "short"
              }).format(timestamp)
            : "ไม่ระบุเวลา"
        };
      })
      .sort((a, b) => {
        const aTime = a.checkedAt ? Date.parse(a.checkedAt) : 0;
        const bTime = b.checkedAt ? Date.parse(b.checkedAt) : 0;
        return bTime - aTime || String(b.id).localeCompare(String(a.id), "en", { numeric: true });
      });
  }

  return { buildQualityHistory };
});
