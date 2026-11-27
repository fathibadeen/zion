import {
  LandingHeader, Hero, ProductExperience, PlatformCapabilities, JourneySection,
  UseStories, Integrations, DeveloperPlatform, TrustSection, FaqSection, FinalCta, LandingFooter,
  LiveDemoSection,
} from '../components/landing/LandingSections';
import { LandingLangProvider } from '../components/landing/LandingSections';
import { PricingSection, SectorTemplatesSection, SupportSection } from '../components/landing/Pricing';

export default function Landing() {
  return (
    <LandingLangProvider>
    <div className="min-h-screen bg-bg text-text-main transition-colors duration-200 antialiased selection:bg-accent-soft">
      <LandingHeader />
      <Hero />
      <ProductExperience />
      <PlatformCapabilities />
      <SectorTemplatesSection />
      <PricingSection />
      <SupportSection />
      <JourneySection />
      <LiveDemoSection />
      <UseStories />
      <Integrations />
      <DeveloperPlatform />
      <TrustSection />
      <FaqSection />
      <FinalCta />
      <LandingFooter />
    </div>
    </LandingLangProvider>
  );
}
