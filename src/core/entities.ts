export interface RecordBase { id:string }
export const phases=["normal","restricted"] as const;
export const evidenceTypes=["packing","carrier","market"] as const;
export type Stage=typeof phases[number];
export type EvidenceType=typeof evidenceTypes[number];
export interface Product extends RecordBase {
  family:string;
  configuration:string;
  grams:number;
  stages:Stage[];
  markets:string[];
}
export interface Agreement extends RecordBase {
  customer:string;
  market:string;
  product:string;
  starts:number;
  ends:number;
  currency:string;
  unit:number;
  require:EvidenceType[];
}
export interface Stock extends RecordBase {
  product:string;
  lot:string;
  plant:string;
  origin:string;
  movement:string|null;
  receivedAt:number;
  status:"awaiting"|"usable"|"hold"|"handed";
  lastInspection:string|null;
}
export interface Inspection extends RecordBase {
  serial:string;
  at:number;
  result:"usable"|"hold";
  reference:string;
  notes:string;
}
export interface ContractOrder extends RecordBase {
  agreement:string;
  customer:string;
  product:string;
  market:string;
  count:number;
  partial:boolean;
  due:number;
  createdAt:number;
  cancelledAt:number|null;
}
export interface Reservation extends RecordBase {
  order:string;
  serial:string;
  createdAt:number;
  expires:number;
  state:"live"|"released"|"expired"|"handed";
  wave:string|null;
  endedAt:number|null;
}
export interface Slot extends RecordBase {
  dock:string;
  plant:string;
  route:string;
  markets:string[];
  stage:Stage;
  from:number;
  until:number;
  maxGrams:number;
  maxUnits:number;
  blockedAt:number|null;
}
export interface Wave extends RecordBase {
  order:string;
  slot:string;
  reservations:string[];
  revision:number;
  status:"draft"|"cleared"|"handed"|"cancelled";
  openedAt:number;
  seal:string|null;
  signedAt:number|null;
  handedAt:number|null;
  carrierReceipt:string|null;
  note:string|null;
}
export interface Evidence extends RecordBase {
  wave:string;
  type:EvidenceType;
  digest:string;
  addedAt:number;
  validUntil:number;
  revision:number;
  withdrawnAt:number|null;
}
export interface Offer extends RecordBase {
  wave:string;
  order:string;
  customer:string;
  market:string;
  carrierReceipt:string;
  serials:string[];
  shippedAt:number;
  amount:number;
  currency:string;
}
export interface ReceiverNotice extends RecordBase {
  wave:string;
  customer:string;
  serial:string;
  grade:"accepted"|"missing"|"unusable";
  at:number;
  reference:string;
}
export interface Dispute extends RecordBase {
  notice:string;
  serial:string;
  wave:string;
  order:string;
  state:"open"|"rejected"|"credited";
  amount:number;
  currency:string;
  openedAt:number;
  closedAt:number|null;
  decision:string|null;
}
export interface Posting extends RecordBase {
  customer:string;
  wave:string;
  order:string;
  caseId:string|null;
  kind:"charge"|"credit";
  amount:number;
  currency:string;
  at:number;
  batch:string|null;
}
export interface Bill extends RecordBase {
  customer:string;
  currency:string;
  day:number;
  amounts:string[];
  net:number;
  issuedAt:number;
  acknowledgedAt:number|null;
}
export interface Tables {
  products:Product;
  agreements:Agreement;
  stock:Stock;
  inspections:Inspection;
  orders:ContractOrder;
  reservations:Reservation;
  slots:Slot;
  waves:Wave;
  evidence:Evidence;
  offers:Offer;
  notices:ReceiverNotice;
  disputes:Dispute;
  postings:Posting;
  bills:Bill;
  moves:Move;
  lotHolds:HoldNotice;
  packs:Pack;
  remittances:Remittance;
  allocations:PaymentAllocation;
  journeys:Journey;
  transitEvents:TransitEvent;
}

export interface Move extends RecordBase {
  from:string;
  to:string;
  serials:string[];
  carrier:string;
  due:number;
  createdAt:number;
  state:"planned"|"in_transit"|"arrived"|"cancelled";
  handedAt:number|null;
  arrivedAt:number|null;
  outbound:string|null;
  inbound:string|null;
  exceptions:Array<{serial:string;condition:"intact"|"damaged"}>;
}

export interface HoldNotice extends RecordBase {
  lot:string;
  reason:string;
  openedAt:number;
  closedAt:number|null;
  serials:string[];
  shipments:string[];
  closedBy:string|null;
}

export interface Pack extends RecordBase {
  wave:string;
  revision:number;
  serials:string[];
  tare:number;
  preparedAt:number;
  placement:"pallet"|"carton";
  check:{result:"accepted"|"rejected";at:number;grams:number;reference:string}|null;
  retiredAt:number|null;
}

export interface Remittance extends RecordBase {
  customer:string;
  currency:string;
  cents:number;
  creditedAt:number;
  receivedAt:number;
  transferReference:string;
  revokedAt:number|null;
}

export interface PaymentAllocation extends RecordBase {
  remittance:string;
  bill:string;
  cents:number;
  enteredAt:number;
  releasedAt:number|null;
  reason:string|null;
}

export interface Journey extends RecordBase {
  wave:string;
  carrier:string;
  publishedAt:number;
  checkpoints:Array<{place:string;from:number;until:number}>;
}
export interface TransitEvent extends RecordBase {
  journey:string;
  place:string;
  progress:"arrival"|"release"|"exception"|"resume";
  at:number;
  recordedAt:number;
  reference:string;
  reason:string|null;
}
