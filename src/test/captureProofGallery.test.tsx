import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { CaptureProofGallery } from '../components/attendance/CaptureProofGallery';
import type { Attendance } from '../types';
import type { CaptureMetadata } from '../services/dualCamera/types';

const meta: CaptureMetadata = {
  mode: 'SEQUENTIAL',
  source: 'webcam',
  skewMs: 1840,
  skewSource: 'sequential',
  frontCapturedAt: 1000,
  rearCapturedAt: 2840,
  environment: 'test',
  capabilities: { native: false, simultaneous: false, sequential: true, videoInputs: 2 },
};

const record = (over: Partial<Attendance> = {}): Attendance => ({
  id: 'A1',
  employeeId: 'E1',
  date: '2026-12-09',
  status: 'PRESENT',
  checkIn: '09:00',
  selfie: 'data:image/jpeg;base64,front',
  contextPhoto: 'data:image/jpeg;base64,rear',
  captureMode: 'CONCURRENT',
  captureSkewMs: 0,
  captureMeta: { ...meta, mode: 'CONCURRENT', skewMs: 0, skewSource: 'same-frame' },
  ...over,
});

describe('CaptureProofGallery', () => {
  it('renders the check-in pair with its capture strategy', () => {
    render(<CaptureProofGallery record={record()} />);
    expect(screen.getByText(/dual-camera proof/i)).toBeInTheDocument();
    expect(screen.getByText(/^check-in$/i)).toBeInTheDocument();
    expect(screen.getByText(/simultaneous/i)).toBeInTheDocument();
    expect(screen.getByText(/both frames captured together/i)).toBeInTheDocument();
    expect(screen.getByAltText(/check-in front camera photo/i)).toHaveAttribute('src', 'data:image/jpeg;base64,front');
    expect(screen.getByAltText(/check-in rear camera photo/i)).toHaveAttribute('src', 'data:image/jpeg;base64,rear');
  });

  it('renders both pairs when check-out photos exist', () => {
    render(<CaptureProofGallery record={record({
      checkoutSelfie: 'data:image/jpeg;base64,out-front',
      checkoutContextPhoto: 'data:image/jpeg;base64,out-rear',
      checkoutCaptureMode: 'SEQUENTIAL',
      checkoutCaptureSkewMs: 1840,
      checkoutCaptureMeta: meta,
    })} />);
    expect(screen.getByText(/^check-out$/i)).toBeInTheDocument();
    expect(screen.getByText(/captured 1.8 s apart/i)).toBeInTheDocument();
    expect(screen.getByAltText(/check-out rear camera photo/i)).toHaveAttribute('src', 'data:image/jpeg;base64,out-rear');
  });

  it('labels a legacy record with no dual metadata', () => {
    render(<CaptureProofGallery record={record({ contextPhoto: undefined, captureMode: undefined, captureSkewMs: undefined, captureMeta: undefined })} />);
    expect(screen.getByText(/no dual-camera metadata/i)).toBeInTheDocument();
  });
});
