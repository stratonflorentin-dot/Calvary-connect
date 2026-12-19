import { NextResponse } from 'next/server';
import { InsuranceService } from '@/services/insurance-service';
import { apiErrorResponse, requireStaff } from '@/lib/api-auth';

const INSURANCE_ROLES = ['CEO', 'ADMIN', 'HR', 'OPERATOR', 'ACCOUNTANT', 'MECHANIC'];

// Claims filed against one policy (the policy page's Claims list).
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    await requireStaff(req, INSURANCE_ROLES);
    const { id } = await params;
    const data = await InsuranceService.getClaimsByInsurance(id);
    return NextResponse.json({ data });
  } catch (err) {
    return apiErrorResponse(err, 'Could not load claims');
  }
}
