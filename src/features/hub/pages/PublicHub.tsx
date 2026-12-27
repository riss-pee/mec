import React, { useState, useEffect } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import {
  ArrowUpRight,
  BookOpen,
  ChevronLeft,
  ChevronRight,
  Gamepad2,
  GraduationCap,
  PlayCircle,
} from 'lucide-react';
import { LegalViewId } from '../../../types/legal';
import { useAuth } from '../../auth/AuthContext';

export type FilterCategory = 'all' | 'fractions' | 'geometry' | 'arithmetic' | 'physics';

interface PublicHubProps {
  onSelectModule: (id: string) => void;
  onNavigateLegal: (viewId: LegalViewId) => void;
  onOpenStoragePreferences: () => void;
  onNavigateClassroom: () => void;
  onNavigateTeacher: () => void;
  selectedCategory: FilterCategory;
  setSelectedCategory: (cat: FilterCategory) => void;
  scrollToSection: (elementId: string, category?: FilterCategory) => void;
}

const HERO_SLIDES = [
  {
    id: 'journey',
    title: 'Empowering Your Educational Journey',
    subtitle:
      'Interactive STEM games, structured video lectures, and bilingual learning labs built for clarity and curiosity.',
    ctaLabel: 'Explore Interactive Games',
    ctaTarget: 'games',
    image: '/images/dest-games.png',
    destinationLabel: 'Games Studio',
  },
  {
    id: 'doing',
    title: 'Master Math and Physics by Doing',
    subtitle:
      'Manipulate fractions, axial symmetry, Soroban mental math, and real-time ray optics directly in your browser.',
    ctaLabel: 'Browse Course Library',
    ctaTarget: 'courses',
    image: '/images/dest-optics.png',
    destinationLabel: 'Ray Optics & Labs',
  },
  {
    id: 'schedule',
    title: 'Learn on Your Schedule, Anywhere',
    subtitle:
      'Switch seamlessly between English and Mizo, follow guided video courses, and track your progress across devices.',
    ctaLabel: 'Create Free Account',
    ctaTarget: 'auth',
    image: '/images/dest-courses.png',
    destinationLabel: 'Course Library',
  },
];

const PLAYABLE_DOMAINS = [
  {
    id: 'fractions',
    title: 'Fractions & Visual Ratios',
    summary: 'Visual pie cutters, custom grids, decimals, and percentages.',
    modules: 'Fraction Zirna Playground, Fraction Grid MIZO',
  },
  {
    id: 'geometry',
    title: 'Geometry & Spatial Puzzles',
    summary: 'Axial reflections across 30 levels and Cartesian vector defense.',
    modules: 'Symmetry Mirror Match, Coordinate Cannon Defense',
  },
  {
    id: 'arithmetic',
    title: 'Arithmetic & Mental Math',
    summary: 'Classical Japanese Soroban abacus and integer number lines.',
    modules: 'Interactive Abacus Studio, Number Line Cruiser',
  },
  {
    id: 'physics',
    title: 'Physics & Ray Optics',
    summary: 'Snell’s Law refraction, concave/convex lenses, and mirrors.',
    modules: 'Optics Lab & Ray Sandbox',
  },
];

export const PublicHub: React.FC<PublicHubProps> = () => {
  const { openAuthModal } = useAuth();
  const [activeSlide, setActiveSlide] = useState(0);
  const [isHeroPaused, setIsHeroPaused] = useState(false);

  useEffect(() => {
    if (isHeroPaused) return;
    const timer = setInterval(() => {
      setActiveSlide((prev) => (prev + 1) % HERO_SLIDES.length);
    }, 6000);
    return () => clearInterval(timer);
  }, [isHeroPaused]);

  const currentHero = HERO_SLIDES[activeSlide];

  const handleOpenGames = (category?: string) => {
    window.location.hash = category ? `games?category=${category}` : 'games';
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleOpenCourses = () => {
    window.location.hash = 'courses';
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  return (
    <div className="bg-white text-[#134E4A] selection:bg-[#CCFBF1] selection:text-[#134E4A]">
      {/* 1. Hero Carousel Card (Blinds + Subtle Ken Burns Zoom + Background Images) */}
      <section className="bg-[#F0FDFA] py-6 sm:py-10 px-4 sm:px-8 border-b border-teal-100">
        <div
          onMouseEnter={() => setIsHeroPaused(true)}
          onMouseLeave={() => setIsHeroPaused(false)}
          onFocus={() => setIsHeroPaused(true)}
          onBlur={() => setIsHeroPaused(false)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowRight') {
              setActiveSlide((prev) => (prev + 1) % HERO_SLIDES.length);
            } else if (e.key === 'ArrowLeft') {
              setActiveSlide((prev) => (prev - 1 + HERO_SLIDES.length) % HERO_SLIDES.length);
            }
          }}
          className="relative max-w-7xl mx-auto rounded-3xl overflow-hidden bg-[#082220] text-white border border-[#115E59] shadow-[0_24px_60px_-15px_rgba(8,34,32,0.45)]"
        >
          {/* Crossfading + Ken Burns Zooming Background Images */}
          <AnimatePresence mode="sync">
            <motion.img
              key={`hero-bg-${currentHero.id}`}
              src={currentHero.image}
              alt={currentHero.title}
              initial={{ opacity: 0, scale: 1.0 }}
              animate={{ opacity: 0.55, scale: 1.07 }}
              exit={{ opacity: 0 }}
              transition={{
                opacity: { duration: 0.65, ease: 'easeOut' },
                scale: { duration: 6.2, ease: 'easeOut' },
              }}
              className="pointer-events-none absolute inset-0 w-full h-full object-cover will-change-transform"
            />
          </AnimatePresence>

          {/* Readability scrim */}
          <div className="pointer-events-none absolute inset-0 bg-gradient-to-r from-[#061A19]/95 via-[#061A19]/80 to-[#061A19]/35" />

          {/* Staggered Vertical Blinds / Stripe Reveal across the Carousel Card */}
          <div
            key={`hero-blinds-${currentHero.id}`}
            className="pointer-events-none absolute inset-0 z-10 flex"
          >
            {[0, 1, 2, 3, 4, 5, 6, 7].map((stripe) => (
              <motion.div
                key={stripe}
                initial={{ scaleX: 1 }}
                animate={{ scaleX: 0 }}
                transition={{
                  duration: 0.52,
                  delay: stripe * 0.04,
                  ease: [0.23, 1, 0.32, 1],
                }}
                style={{ transformOrigin: 'right center' }}
                className="h-full flex-1 bg-[#061A19]"
              />
            ))}
          </div>

          {/* Carousel Card Foreground Content */}
          <div className="relative z-20 px-6 sm:px-12 lg:px-16 py-14 sm:py-20">
            <div className="flex items-start justify-between gap-6">
              <div className="max-w-3xl">
                <motion.div
                  key={`hero-copy-${currentHero.id}`}
                  initial={{ opacity: 0, y: 12 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ duration: 0.38, delay: 0.12, ease: [0.23, 1, 0.32, 1] }}
                >
                  <h1 className="text-3xl sm:text-5xl lg:text-[3.25rem] font-bold tracking-[-0.025em] leading-[1.1] text-white">
                    {currentHero.title}
                  </h1>
                  <p className="mt-5 text-base sm:text-lg text-teal-50/85 leading-relaxed max-w-2xl">
                    {currentHero.subtitle}
                  </p>

                  <div className="mt-8 flex flex-wrap items-center gap-3.5">
                    <button
                      onClick={() => {
                        if (currentHero.ctaTarget === 'auth') {
                          openAuthModal('sign-up');
                        } else if (currentHero.ctaTarget === 'courses') {
                          handleOpenCourses();
                        } else {
                          handleOpenGames();
                        }
                      }}
                      className="inline-flex items-center gap-2 px-6 py-3 rounded-lg bg-[#0D9488] hover:bg-[#14B8A6] text-white font-semibold text-sm transition-all duration-150 active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2DD4BF] focus-visible:ring-offset-2 focus-visible:ring-offset-[#061A19] cursor-pointer shadow-sm"
                    >
                      <span>{currentHero.ctaLabel}</span>
                      <ArrowUpRight className="w-4 h-4" />
                    </button>

                    <button
                      onClick={() => {
                        if (currentHero.ctaTarget === 'courses') {
                          handleOpenGames();
                        } else {
                          handleOpenCourses();
                        }
                      }}
                      className="inline-flex items-center gap-2 px-5 py-3 rounded-lg bg-white/10 hover:bg-white/15 border border-white/20 text-white font-semibold text-sm transition-all duration-150 active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/60 cursor-pointer"
                    >
                      {currentHero.ctaTarget === 'courses' ? (
                        <>
                          <Gamepad2 className="w-4 h-4 text-[#2DD4BF]" />
                          <span>Explore Interactive Games</span>
                        </>
                      ) : (
                        <>
                          <PlayCircle className="w-4 h-4 text-[#2DD4BF]" />
                          <span>Browse Course Library</span>
                        </>
                      )}
                    </button>
                  </div>
                </motion.div>
              </div>

              {/* Prev / Next Carousel Controls */}
              <div className="hidden sm:flex items-center gap-2 shrink-0 pt-1">
                <button
                  type="button"
                  aria-label="Previous hero slide"
                  onClick={() =>
                    setActiveSlide((prev) => (prev - 1 + HERO_SLIDES.length) % HERO_SLIDES.length)
                  }
                  className="w-10 h-10 rounded-full bg-white/10 hover:bg-white/20 border border-white/15 text-white flex items-center justify-center transition-colors cursor-pointer"
                >
                  <ChevronLeft className="w-5 h-5" />
                </button>
                <button
                  type="button"
                  aria-label="Next hero slide"
                  onClick={() => setActiveSlide((prev) => (prev + 1) % HERO_SLIDES.length)}
                  className="w-10 h-10 rounded-full bg-white/10 hover:bg-white/20 border border-white/15 text-white flex items-center justify-center transition-colors cursor-pointer"
                >
                  <ChevronRight className="w-5 h-5" />
                </button>
              </div>
            </div>

            {/* Slide Switcher Pills */}
            <div className="mt-10 flex flex-wrap items-center justify-between gap-4">
              <div className="flex flex-wrap items-center gap-2">
                {HERO_SLIDES.map((slide, idx) => (
                  <button
                    key={slide.id}
                    aria-label={`Hero slide ${idx + 1}: ${slide.destinationLabel}`}
                    onClick={() => setActiveSlide(idx)}
                    className={`px-3.5 py-1.5 rounded-full text-xs font-medium transition-all duration-200 cursor-pointer ${
                      activeSlide === idx
                        ? 'bg-[#2DD4BF] text-[#061A19] font-semibold'
                        : 'bg-white/10 text-teal-100/80 hover:bg-white/20'
                    }`}
                  >
                    {slide.destinationLabel}
                  </button>
                ))}
              </div>

              <div className="flex sm:hidden items-center gap-2">
                <button
                  type="button"
                  aria-label="Previous hero slide"
                  onClick={() =>
                    setActiveSlide((prev) => (prev - 1 + HERO_SLIDES.length) % HERO_SLIDES.length)
                  }
                  className="w-9 h-9 rounded-full bg-white/10 border border-white/15 text-white flex items-center justify-center cursor-pointer"
                >
                  <ChevronLeft className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  aria-label="Next hero slide"
                  onClick={() => setActiveSlide((prev) => (prev + 1) % HERO_SLIDES.length)}
                  className="w-9 h-9 rounded-full bg-white/10 border border-white/15 text-white flex items-center justify-center cursor-pointer"
                >
                  <ChevronRight className="w-4 h-4" />
                </button>
              </div>
            </div>

            {/* Grounded Capabilities Row */}
            <div className="mt-12 pt-8 border-t border-white/15 grid grid-cols-1 sm:grid-cols-3 gap-8 text-sm">
              <div className="flex items-start gap-3">
                <Gamepad2 className="w-5 h-5 text-[#2DD4BF] shrink-0 mt-0.5" />
                <div>
                  <h3 className="font-semibold text-white">Interactive Learning</h3>
                  <p className="text-teal-100/75 text-xs mt-1 leading-relaxed">
                    Hands-on math and physics games rendered securely in your browser.
                  </p>
                </div>
              </div>
              <div className="flex items-start gap-3">
                <BookOpen className="w-5 h-5 text-[#2DD4BF] shrink-0 mt-0.5" />
                <div>
                  <h3 className="font-semibold text-white">Video Lectures</h3>
                  <p className="text-teal-100/75 text-xs mt-1 leading-relaxed">
                    Free and Pro structured courses taught step by step.
                  </p>
                </div>
              </div>
              <div className="flex items-start gap-3">
                <GraduationCap className="w-5 h-5 text-[#2DD4BF] shrink-0 mt-0.5" />
                <div>
                  <h3 className="font-semibold text-white">Bilingual Study Material</h3>
                  <p className="text-teal-100/75 text-xs mt-1 leading-relaxed">
                    Aligned with school curricula in both English and Mizo.
                  </p>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* 2. Explore What You Can Play & Learn (Online Course/E-learning Palette) */}
      <section id="explore-workshops" className="py-20 sm:py-28 bg-white">
        <div className="max-w-7xl mx-auto px-4 sm:px-8">
          <div className="flex flex-col md:flex-row md:items-end justify-between gap-6 pb-10 border-b border-teal-100">
            <div className="max-w-2xl">
              <h2 className="text-3xl sm:text-4xl font-bold tracking-[-0.02em] text-[#134E4A]">
                Explore What You Can Play &amp; Learn
              </h2>
              <p className="text-slate-600 mt-3 text-base leading-relaxed">
                Select a subject area to jump directly into the Games Studio, or open the Course Library for guided video lectures.
              </p>
            </div>

            <button
              onClick={() => handleOpenGames()}
              className="shrink-0 inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-[#134E4A] hover:bg-[#0F3F3C] text-white text-sm font-semibold transition-all duration-150 active:scale-[0.98] cursor-pointer"
            >
              <Gamepad2 className="w-4 h-4 text-[#2DD4BF]" />
              <span>Open Games Studio</span>
            </button>
          </div>

          <div className="mt-10 grid grid-cols-1 lg:grid-cols-12 gap-10 items-start">
            {/* Left: Structured Domain Directory */}
            <div className="lg:col-span-7 divide-y divide-teal-100 border-y border-teal-100">
              {PLAYABLE_DOMAINS.map((domain) => (
                <button
                  key={domain.id}
                  type="button"
                  onClick={() => handleOpenGames(domain.id)}
                  className="group w-full text-left py-6 flex items-start justify-between gap-6 hover:bg-[#F0FDFA] px-3 -mx-3 rounded-xl transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0D9488]"
                >
                  <div>
                    <h3 className="text-lg font-semibold text-[#134E4A] group-hover:text-[#0D9488] transition-colors">
                      {domain.title}
                    </h3>
                    <p className="text-sm text-slate-600 mt-1">{domain.summary}</p>
                    <p className="text-xs font-medium text-slate-500 mt-2">{domain.modules}</p>
                  </div>
                  <span className="shrink-0 mt-1 inline-flex items-center gap-1 text-xs font-semibold text-[#0D9488] group-hover:text-[#0F766E]">
                    <span>Explore</span>
                    <ArrowUpRight className="w-4 h-4 transition-transform duration-150 group-hover:translate-x-0.5 group-hover:-translate-y-0.5" />
                  </span>
                </button>
              ))}
            </div>

            {/* Right: Featured Course Library Panel */}
            <div className="lg:col-span-5 bg-[#F0FDFA] border border-[#99F6E4] rounded-2xl p-7 sm:p-8">
              <div className="w-11 h-11 rounded-xl bg-[#0D9488] text-white flex items-center justify-center mb-5">
                <BookOpen className="w-5 h-5" />
              </div>
              <h3 className="text-2xl font-bold tracking-[-0.015em] text-[#134E4A]">
                Course Library &amp; Video Lectures
              </h3>
              <p className="text-sm text-slate-700 mt-2.5 leading-relaxed">
                Follow structured Free and Pro courses combining teacher-recorded video lectures, progress tracking, and interactive lab challenges.
              </p>

              <ul className="mt-6 space-y-2.5 text-sm text-[#134E4A]">
                <li className="flex items-center gap-2.5">
                  <span className="w-1.5 h-1.5 rounded-full bg-[#EA580C] shrink-0" />
                  <span>Free introductory courses and demo video lectures</span>
                </li>
                <li className="flex items-center gap-2.5">
                  <span className="w-1.5 h-1.5 rounded-full bg-[#EA580C] shrink-0" />
                  <span>Automatic lesson completion and progress bar</span>
                </li>
                <li className="flex items-center gap-2.5">
                  <span className="w-1.5 h-1.5 rounded-full bg-[#EA580C] shrink-0" />
                  <span>Clear separation between Free and Paid curriculum</span>
                </li>
              </ul>

              <button
                onClick={handleOpenCourses}
                className="mt-7 w-full inline-flex items-center justify-center gap-2 px-5 py-3 rounded-lg bg-[#0D9488] hover:bg-[#0F766E] text-white text-sm font-semibold transition-all duration-150 active:scale-[0.98] cursor-pointer"
              >
                <span>Browse Courses</span>
                <ArrowUpRight className="w-4 h-4" />
              </button>
            </div>
          </div>
        </div>
      </section>

      {/* 3. The Learning Experience Section */}
      <section id="learning-experience" className="py-20 sm:py-28 bg-[#F0FDFA]/60 border-t border-teal-100">
        <div className="max-w-7xl mx-auto px-4 sm:px-8">
          <div className="max-w-2xl mb-14">
            <h2 className="text-3xl sm:text-4xl font-bold tracking-[-0.02em] text-[#134E4A]">
              The Learning Experience
            </h2>
            <p className="text-slate-600 mt-3 text-base leading-relaxed">
              Built to replace passive memorization with active exploration, instant feedback, and structured mentorship.
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-10 border-t border-teal-200/70 pt-10">
            <div>
              <h3 className="text-2xl font-bold text-[#134E4A] tracking-[-0.015em]">Learn by doing</h3>
              <p className="mt-3 text-slate-600 text-sm leading-relaxed">
                Manipulate fractions, reflections, Soroban beads, and laser rays directly in interactive labs instead of static worksheets.
              </p>
            </div>

            <div>
              <h3 className="text-2xl font-bold text-[#134E4A] tracking-[-0.015em]">Learn with experts</h3>
              <p className="mt-3 text-slate-600 text-sm leading-relaxed">
                Follow curated video lectures from educators, join live classroom arenas, and track mastery across every topic.
              </p>
            </div>

            <div>
              <h3 className="text-2xl font-bold text-[#134E4A] tracking-[-0.015em]">Learn on your schedule</h3>
              <p className="mt-3 text-slate-600 text-sm leading-relaxed">
                Self-paced courses and games available anytime across desktop and mobile, with progress synced to your account.
              </p>
            </div>
          </div>
        </div>
      </section>

      {/* 4. Learn Skills on the go Executive Banner */}
      <section className="bg-white border-t border-teal-100 py-16 sm:py-24">
        <div className="max-w-7xl mx-auto px-4 sm:px-8">
          <div className="bg-[#F0FDFA] border border-[#99F6E4] rounded-2xl p-8 sm:p-12 flex flex-col lg:flex-row lg:items-center justify-between gap-8">
            <div className="max-w-2xl">
              <h2 className="text-3xl sm:text-4xl font-bold tracking-[-0.02em] leading-[1.15] text-[#134E4A]">
                Learn Skills on the go. Anytime, Anywhere.
              </h2>
              <p className="mt-3 text-slate-700 text-base">
                Create your free learner account in seconds or jump straight into the interactive games studio.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-3 shrink-0">
              <button
                onClick={() => openAuthModal('sign-up')}
                className="px-6 py-3 rounded-lg bg-[#EA580C] hover:bg-[#C2410C] text-white font-semibold text-sm transition-all duration-150 active:scale-[0.98] cursor-pointer shadow-xs"
              >
                Get Started Free
              </button>
              <button
                onClick={() => handleOpenGames()}
                className="px-6 py-3 rounded-lg bg-[#134E4A] hover:bg-[#0F3F3C] text-white font-semibold text-sm transition-all duration-150 active:scale-[0.98] cursor-pointer"
              >
                Open Games Studio
              </button>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
};
