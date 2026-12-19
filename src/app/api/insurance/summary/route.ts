import { NextResponse } from 'next/server';
import { InsuranceService } from '@/services/insurance-service';
import { ApiAuthError, requireStaff } from '@/lib/api-auth';

const INSURANCE_ROLES = ['CEO', 'ADMIN', 'HR', 'OPERATOR', 'ACCOUNTANT', 'MECHANIC'];

export async function GET(req: Request) {
    try {
        // Require a valid session — service-role reads must not be unauthenticated.
        await requireStaff(req, INSURANCE_ROLES);
        const summary = await InsuranceService.getInsuranceSummary();
        return NextResponse.json({ data: summary });
    } catch (error: any) {
        console.error('GET /api/insurance/summary error:', error);
        const status = error instanceof ApiAuthError ? error.status : 500;
        return NextResponse.json({ error: error.message }, { status });
    }
}
