// Invoices for the Cozy Contracts, from about -$850 to $1,900. A job can lose money and still count.
// Demolition Day has no board: smashing everything always pays the same.
const job = (id, name) => ({ id, name, format: 'cash', better: 'high', min: -2_000, max: 4_000, minSeconds: 8, season: 1 })

export default [
  job('bungalow', 'Biscuit’s Bungalow'),
  job('loft', 'Mochi’s Seaside Loft'),
  job('estate', 'Reginald’s Estate'),
  job('arcade', 'Beans’ Arcade'),
  job('observatory', 'Void’s Observatory')
]
