// AaITR Reader headings report qualitative stock, not a checkout URL or count.
export function statusFromSnapshotStock(label) {
  if (/^(?:Sold Out|Out of Stock|已售罄|售罄|缺货|无货)$/i.test(label)) return "unavailable";
  if (/^(?:Limited Stock|Plenty in Stock|In Stock|库存充足|库存不足|有货)$/i.test(label)) return "available";
  return "unknown";
}
