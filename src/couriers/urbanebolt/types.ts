/**
 * Wire types for UrbaneBolt's UAT API, taken directly from the published
 * Postman collection ("UrbaneBolt Customer API_Documents_UAT"). The
 * collection ships zero example responses, so response shapes below
 * (UrbaneBoltManifestResult, UrbaneBoltTrackingResponse, ...) are our best
 * reasonable inference from field names and REST convention, kept
 * intentionally permissive (see mapper.ts) and documented as an assumption in
 * DESIGN.md.
 */

export interface UrbaneBoltAuthRequest {
  username: string;
  password: string;
}

export interface UrbaneBoltAuthResponse {
  token: string;
  // Some UrbaneBolt environments are reported to return `expiresIn` (seconds);
  // treated as optional since it isn't documented. See client.ts for how we
  // handle its absence.
  expiresIn?: number;
}

export type UrbaneBoltAddressType = 'Home' | 'Office' | 'Seller';

/** One entry in the array body accepted by POST /services/manifest/. */
export interface UrbaneBoltManifestItem {
  customerCode: string;
  orderNumber: string;
  declaredValue: number;
  itemDescription: string;
  collectableValue: number;
  height: number;
  length: number;
  pieces: number;
  weight: number;
  breadth: number;
  serviceType: string; // e.g. "SDD" (Same Day Delivery), "NDD" (Next Day Delivery)
  payMode: 'COD' | 'PPD';

  rtnCity: string;
  rtnName: string;
  rtnEmail: string;
  rtnState: string;
  rtnMobile: number;
  rtnAddress: string;
  rtnAddressType: UrbaneBoltAddressType;
  rtnCountry: string;
  rtnPincode: number;

  shprCity: string;
  shprName: string;
  shprEmail: string;
  shprState: string;
  shprMobile: number;
  shprAddress: string;
  shprAddressType: UrbaneBoltAddressType;
  shprCountry: string;
  shprPincode: number;

  consCity: string;
  consName: string;
  consEmail: string;
  consState: string;
  consMobile: number;
  consAddress: string;
  consAddressType: UrbaneBoltAddressType;
  consCountry: string;
  consPincode: number;

  invoiceNumber: string;
  invoiceDate: string;
  invoiceValue: number;
  itemQuantity: number;
}

/** Inferred per-item result of a manifest call. */
export interface UrbaneBoltManifestResultItem {
  orderNumber: string;
  awb?: string;
  waybill?: string;
  referenceId?: string;
  shipmentId?: string;
  status?: string;
  success?: boolean;
  error?: string;
  message?: string;
}

export type UrbaneBoltManifestResponse =
  | UrbaneBoltManifestResultItem[]
  | { data: UrbaneBoltManifestResultItem[] };

export interface UrbaneBoltTrackingEvent {
  status: string;
  remark?: string;
  statusDateTime?: string;
  updatedAt?: string;
  location?: string;
}

export interface UrbaneBoltTrackingResponse {
  awb?: string;
  currentStatus?: string;
  status?: string;
  scans?: UrbaneBoltTrackingEvent[];
  trackingHistory?: UrbaneBoltTrackingEvent[];
  history?: UrbaneBoltTrackingEvent[];
}

export interface UrbaneBoltCancelRequest {
  awbs: string;
}

export interface UrbaneBoltCancelResponseItem {
  awb: string;
  success?: boolean;
  status?: string;
  message?: string;
}

export type UrbaneBoltCancelResponse =
  | UrbaneBoltCancelResponseItem
  | UrbaneBoltCancelResponseItem[]
  | { data: UrbaneBoltCancelResponseItem[] };

/** Generic shape UrbaneBolt is assumed to use for 4xx error bodies. */
export interface UrbaneBoltErrorResponse {
  message?: string;
  error?: string;
  errors?: Array<{ field?: string; message: string }>;
}
