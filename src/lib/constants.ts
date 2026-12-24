import type { ServiceId } from './types.ts';

export const ADMIN_EMAIL = 'abhayk78554@gmail.com';
export const DEFAULT_MONTHLY_QUOTA = 10;

export const SERVICE_IDS: ServiceId[] = ['service-1', 'service-2', 'service-3'];

export const PROVIDER_IDS: string[] = [
  'provider-1',
  'provider-2',
  'provider-3',
  'provider-4',
  'provider-5',
  'provider-6',
  'provider-7',
  'provider-8',
];

export interface ServiceSeed {
  id: ServiceId;
  name: string;
  description: string;
  mandatoryProviderIds: string[];
  rotationProviderIds: string[];
  requiredRotationCount: number;
}

export const SERVICE_RULES: Record<ServiceId, ServiceSeed> = {
  'service-1': {
    id: 'service-1',
    name: 'Service 1',
    description: 'Mandatory delivery to Provider 1 plus 2 rotating providers from Providers 2, 3, and 4.',
    mandatoryProviderIds: ['provider-1'],
    rotationProviderIds: ['provider-2', 'provider-3', 'provider-4'],
    requiredRotationCount: 2,
  },
  'service-2': {
    id: 'service-2',
    name: 'Service 2',
    description: 'Mandatory delivery to Provider 5 plus 2 rotating providers from Providers 6, 7, and 8.',
    mandatoryProviderIds: ['provider-5'],
    rotationProviderIds: ['provider-6', 'provider-7', 'provider-8'],
    requiredRotationCount: 2,
  },
  'service-3': {
    id: 'service-3',
    name: 'Service 3',
    description: 'Mandatory delivery to Providers 1 and 4 plus 1 rotating provider from Providers 2, 3, 5, 6, 7, and 8.',
    mandatoryProviderIds: ['provider-1', 'provider-4'],
    rotationProviderIds: [
      'provider-2',
      'provider-3',
      'provider-5',
      'provider-6',
      'provider-7',
      'provider-8',
    ],
    requiredRotationCount: 1,
  },
};

export interface ProviderSeed {
  id: string;
  name: string;
  serviceIds: ServiceId[];
}

export const PROVIDER_SEEDS: ProviderSeed[] = [
  { id: 'provider-1', name: 'Provider 1', serviceIds: ['service-1', 'service-3'] },
  { id: 'provider-2', name: 'Provider 2', serviceIds: ['service-1', 'service-3'] },
  { id: 'provider-3', name: 'Provider 3', serviceIds: ['service-1', 'service-3'] },
  { id: 'provider-4', name: 'Provider 4', serviceIds: ['service-1', 'service-3'] },
  { id: 'provider-5', name: 'Provider 5', serviceIds: ['service-2', 'service-3'] },
  { id: 'provider-6', name: 'Provider 6', serviceIds: ['service-2', 'service-3'] },
  { id: 'provider-7', name: 'Provider 7', serviceIds: ['service-2', 'service-3'] },
  { id: 'provider-8', name: 'Provider 8', serviceIds: ['service-2', 'service-3'] },
];

export const SAMPLE_CITIES = [
  'Bengaluru',
  'Mumbai',
  'Delhi NCR',
  'Pune',
  'Hyderabad',
  'Chennai',
  'Ahmedabad',
  'Jaipur',
  'Kolkata',
  'Kochi',
];

export const SAMPLE_CUSTOMERS = [
  'Aarav Sharma',
  'Priya Nair',
  'Rohan Kulkarni',
  'Ananya Verma',
  'Vikram Desai',
  'Meera Iyer',
  'Kabir Mehta',
  'Sneha Reddy',
  'Aditya Joshi',
  'Divya Menon',
  'Karan Kapoor',
  'Neha Gupta',
  'Siddharth Rao',
  'Pooja Bhat',
  'Arjun Patel',
  'Ishita Sen',
  'Nikhil Malhotra',
  'Ritu Chatterjee',
  'Harsh Vardhan',
  'Tanvi Joshi',
];
