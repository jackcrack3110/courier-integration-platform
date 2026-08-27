import { NormalizedShipmentInput } from '../../src/couriers/types';

export const sampleShipmentInput: NormalizedShipmentInput = {
  orderId: 'ORD-1',
  pickup: {
    name: 'Warehouse',
    phone: '9425018023',
    email: 'warehouse@example.com',
    addressLine1: 'Plot 1',
    city: 'Bhopal',
    state: 'Madhya Pradesh',
    pincode: '462023',
    country: 'IN',
  },
  delivery: {
    name: 'Customer',
    phone: '8320226438',
    email: 'customer@example.com',
    addressLine1: 'House 2',
    city: 'Surat',
    state: 'Gujarat',
    pincode: '395007',
    country: 'IN',
  },
  package: {
    weightKg: 1,
    lengthCm: 10,
    breadthCm: 10,
    heightCm: 10,
    quantity: 1,
    description: 'Books',
    declaredValue: 500,
    invoiceNumber: 'INV-1',
    invoiceDate: '2026-08-20',
  },
  paymentMode: 'COD',
  collectableValue: 500,
  serviceType: 'SAME_DAY',
};
