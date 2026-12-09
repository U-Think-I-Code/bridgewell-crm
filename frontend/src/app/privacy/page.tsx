import type { Metadata } from 'next'

export const metadata: Metadata = {
  title: 'Privacy Policy — Bridgewell Academic Services',
  description: 'Privacy Policy for Bridgewell Academic Services CRM & Lead Management.',
}

export default function PrivacyPolicyPage() {
  return (
    <main className="min-h-screen bg-gray-50 text-gray-800 py-12 px-6">
      <div className="max-w-3xl mx-auto bg-white border border-gray-200 rounded-2xl p-8 shadow-sm space-y-5">
        <h1 className="text-2xl font-bold text-gray-900">Privacy Policy — Bridgewell Academic Services</h1>
        <p className="text-xs text-gray-500">Last updated: December 2026</p>

        <section className="space-y-2 text-sm leading-relaxed">
          <h2 className="text-base font-semibold text-gray-900">1. Information We Collect</h2>
          <p>
            Bridgewell Academic Services collects student enquiry details submitted voluntarily through our Meta
            (Facebook &amp; Instagram) Lead Forms, website forms, and direct consultations, including full name,
            phone number, email address, preferred study destination, academic background, and intake preferences.
          </p>
        </section>

        <section className="space-y-2 text-sm leading-relaxed">
          <h2 className="text-base font-semibold text-gray-900">2. How We Use Your Information</h2>
          <p>
            We use submitted contact and academic information solely to provide study-abroad counseling, visa
            guidance, university application support, and to measure advertising effectiveness via Meta Conversions API.
            We do not sell personal data to third parties.
          </p>
        </section>

        <section className="space-y-2 text-sm leading-relaxed">
          <h2 className="text-base font-semibold text-gray-900">3. Data Security &amp; Retention</h2>
          <p>
            Lead records are stored securely with role-based access control and encrypted transport (HTTPS/TLS).
            Students may request correction or deletion of their data at any time by contacting{' '}
            <a href="mailto:hnconsultancyservices2025@gmail.com" className="text-blue-600 underline">
              hnconsultancyservices2025@gmail.com
            </a>.
          </p>
        </section>
      </div>
    </main>
  )
}
