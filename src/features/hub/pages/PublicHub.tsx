import React, { useState, useEffect } from 'react';
import { motion } from 'motion/react';
import {
  ArrowRight,
  BookOpen,
  Calculator,
  Compass,
  Gamepad2,
  GraduationCap,
  PieChart,
  PlayCircle,
  Sparkles,
  Users,
  Clock,
  CheckCircle2,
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
    eyebrow: 'Mizoram Education Centre • STEM Studio',
    title: 'Empowering Your Educational Journey',
    subtitle:
      'Discover interactive STEM games, structured video courses, and bilingual learning labs built for curious minds.',
    ctaLabel: 'Explore Interactive Games',
    ctaHash: 'games',
  },
  {
    eyebrow: 'Hands-on Visual Learning',
    title: 'Master Math & Physics by Doing',
    subtitle:
      'Visualize fractions, axial symmetry, Japanese Soroban mental math, and real-time ray optics in one place.',
    ctaLabel: 'Browse Course Library',
    ctaHash: 'courses',
  },
  {
    eyebrow: 'Classroom & Exam Ready',
    title: 'Learn on Your Schedule, Anywhere',
    subtitle:
      'Switch seamlessly between English and Mizo, watch video lectures, and join live classroom team challenges.',
    ctaLabel: 'Create Free Account',
    ctaHash: 'auth',
  },
];

const PLAYABLE_DOMAINS = [
  {
    id: 'fractions',
    title: 'Fractions & Visual Ratios',
    description:
      'Slice pies, shade custom grids, and convert between fractions, decimals, and percentages.',
    examples: 'Fraction Zirna Playground • Fraction Grid MIZO',
    accentText: 'text-emerald-700',
    accentBg: 'bg-emerald-50',
    icon: PieChart,
  },
  {
    id: 'geometry',
    title: 'Geometry & Spatial Puzzles',
    description:
      'Master horizontal, vertical, and diagonal symmetry reflections plus Cartesian coordinate defense.',
    examples: 'Symmetry Mirror Match • Coordinate Cannon Defense',
    accentText: 'text-indigo-700',
    accentBg: 'bg-indigo-50',
    icon: Compass,
  },
  {
    id: 'arithmetic',
    title: 'Arithmetic & Mental Math',
    description:
      'Build rapid calculation fluency with a tactile Japanese Soroban abacus and integer number lines.',
    examples: 'Interactive Abacus Studio • Number Line Cruiser',
    accentText: 'text-orange-700',
    accentBg: 'bg-orange-50',
    icon: Calculator,
  },
  {
    id: 'physics',
    title: 'Physics & Ray Optics',
    description:
      'Experiment with Snell’s Law refraction, concave and convex lenses, mirrors, and focal lengths.',
    examples: 'Optics Lab & Ray Sandbox',
    accentText: 'text-sky-700',
    accentBg: 'bg-sky-50',
    icon: Sparkles,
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

  const handleOpenGames = () => {
    window.location.hash = 'games';
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleOpenCourses = () => {
    window.location.hash = 'courses';
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  return (
    <div className="bg-white text-slate-900">
      {/* 1. Hero Section with Picture */}
      <section
        onMouseEnter={() => setIsHeroPaused(true)}
        onMouseLeave={() => setIsHeroPaused(false)}
        onFocus={() => setIsHeroPaused(true)}
        onBlur={() => setIsHeroPaused(false)}
        className="relative overflow-hidden bg-gradient-to-br from-slate-900 via-slate-800 to-emerald-950 text-white"
      >
        <div className="max-w-7xl mx-auto px-4 sm:px-8 py-16 sm:py-24">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-12 items-center">
            <motion.div
              key={activeSlide}
              initial={{ opacity: 0, y: 12 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.35, ease: [0.23, 1, 0.32, 1] }}
              className="lg:col-span-7"
            >
              <p className="text-xs sm:text-sm font-semibold uppercase tracking-wider text-emerald-300 mb-3">
                {currentHero.eyebrow}
              </p>
              <h1 className="text-4xl sm:text-5xl font-bold tracking-tight leading-[1.15] text-white">
                {currentHero.title}
              </h1>
              <p className="mt-5 text-base sm:text-lg text-slate-200 leading-relaxed max-w-2xl">
                {currentHero.subtitle}
              </p>

              <div className="mt-8 flex flex-wrap items-center gap-3">
                <button
                  onClick={() => {
                    if (currentHero.ctaHash === 'auth') {
                      openAuthModal('sign-up');
                    } else {
                      window.location.hash = currentHero.ctaHash;
                    }
                  }}
                  className="inline-flex items-center gap-2 px-6 py-3 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-semibold text-sm transition-transform duration-150 active:scale-[0.98] cursor-pointer shadow-sm"
                >
                  <span>{currentHero.ctaLabel}</span>
                  <ArrowRight className="w-4 h-4" />
                </button>

                <button
                  onClick={handleOpenCourses}
                  className="inline-flex items-center gap-2 px-5 py-3 rounded-lg bg-white/10 hover:bg-white/15 border border-white/20 text-white font-semibold text-sm transition-transform duration-150 active:scale-[0.98] cursor-pointer"
                >
                  <PlayCircle className="w-4 h-4 text-emerald-300" />
                  <span>Course Library</span>
                </button>
              </div>

              {/* Slide Dots */}
              <div className="mt-8 flex items-center gap-2">
                {HERO_SLIDES.map((_, idx) => (
                  <button
                    key={idx}
                    aria-label={`Hero slide ${idx + 1}`}
                    onClick={() => setActiveSlide(idx)}
                    className={`h-2 rounded-full transition-all duration-200 cursor-pointer ${
                      activeSlide === idx ? 'w-8 bg-emerald-400' : 'w-2 bg-white/30 hover:bg-white/50'
                    }`}
                  />
                ))}
              </div>
            </motion.div>

            {/* Hero Picture */}
            <div className="lg:col-span-5">
              <div className="rounded-3xl overflow-hidden border border-white/15 shadow-2xl bg-slate-900/50">
                <img
                  src="/images/hero-stem.png"
                  alt="Interactive STEM fractions, ray optics, and geometry learning studio"
                  className="w-full h-auto object-cover block"
                />
              </div>
            </div>
          </div>

          {/* Subtle quick-value strip */}
          <div className="mt-12 pt-8 border-t border-white/10 grid grid-cols-1 sm:grid-cols-3 gap-6 text-sm">
            <div className="flex items-start gap-3">
              <Gamepad2 className="w-5 h-5 text-emerald-300 shrink-0 mt-0.5" />
              <div>
                <h3 className="font-semibold text-white">Interactive Learning</h3>
                <p className="text-slate-300 text-xs mt-0.5">
                  Hands-on math and physics games rendered securely in your browser.
                </p>
              </div>
            </div>
            <div className="flex items-start gap-3">
              <BookOpen className="w-5 h-5 text-emerald-300 shrink-0 mt-0.5" />
              <div>
                <h3 className="font-semibold text-white">Video Lectures</h3>
                <p className="text-slate-300 text-xs mt-0.5">
                  Free and Pro structured courses taught step by step.
                </p>
              </div>
            </div>
            <div className="flex items-start gap-3">
              <GraduationCap className="w-5 h-5 text-emerald-300 shrink-0 mt-0.5" />
              <div>
                <h3 className="font-semibold text-white">Study Material</h3>
                <p className="text-slate-300 text-xs mt-0.5">
                  Aligned with school curricula and bilingual Mizo/English support.
                </p>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* 3. What Games & Courses Can Be Played (No overwhelming full modules grid here!) */}
      <section id="explore-workshops" className="py-16 sm:py-24 bg-slate-50/70">
        <div className="max-w-7xl mx-auto px-4 sm:px-8">
          <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 mb-10">
            <div>
              <h2 className="text-3xl font-bold tracking-tight text-slate-900">
                Explore What You Can Play &amp; Learn
              </h2>
              <p className="text-slate-600 mt-2 max-w-2xl">
                Choose a learning track below or open the dedicated Games Studio when you are ready to play.
              </p>
            </div>

            <div className="flex items-center gap-3">
              <button
                onClick={handleOpenGames}
                className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-sm font-semibold transition-transform duration-150 active:scale-[0.98] cursor-pointer"
              >
                <Gamepad2 className="w-4 h-4 text-emerald-400" />
                <span>Open Games Studio</span>
                <ArrowRight className="w-4 h-4" />
              </button>
            </div>
          </div>

          {/* 4 Clean Domain Overview Cards (instead of dumping all 7 modules) */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            {PLAYABLE_DOMAINS.map((domain) => {
              const Icon = domain.icon;
              return (
                <div
                  key={domain.id}
                  onClick={() => {
                    window.location.hash = `games?category=${domain.id}`;
                    window.scrollTo({ top: 0, behavior: 'smooth' });
                  }}
                  className="group bg-white rounded-3xl border border-slate-200 p-7 shadow-xs hover:shadow-md hover:-translate-y-0.5 transition-all duration-200 ease-[cubic-bezier(0.23,1,0.32,1)] cursor-pointer flex flex-col justify-between"
                >
                  <div>
                    <div className="flex items-center gap-3 mb-4">
                      <div className={`w-11 h-11 rounded-2xl ${domain.accentBg} flex items-center justify-center`}>
                        <Icon className={`w-5 h-5 ${domain.accentText}`} />
                      </div>
                      <h3 className={`text-xl font-bold ${domain.accentText}`}>{domain.title}</h3>
                    </div>
                    <p className="text-slate-600 text-sm leading-relaxed">{domain.description}</p>
                  </div>

                  <div className="mt-6 pt-4 border-t border-slate-100 flex items-center justify-between text-xs">
                    <span className="text-slate-500 font-medium">{domain.examples}</span>
                    <span className="inline-flex items-center gap-1 font-semibold text-slate-900 group-hover:text-emerald-700">
                      View Games
                      <ArrowRight className="w-3.5 h-3.5" />
                    </span>
                  </div>
                </div>
              );
            })}
          </div>

          {/* Course Library Banner */}
          <div className="mt-8 bg-white rounded-3xl border border-slate-200 p-6 sm:p-8 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 shadow-xs">
            <div className="flex items-start gap-4">
              <div className="w-12 h-12 rounded-2xl bg-emerald-50 flex items-center justify-center shrink-0">
                <BookOpen className="w-6 h-6 text-emerald-700" />
              </div>
              <div>
                <h3 className="text-lg font-bold text-slate-900">
                  Course Library &amp; Video Lectures
                </h3>
                <p className="text-sm text-slate-600 mt-0.5">
                  Browse free and paid courses with guided video lectures paired with interactive STEM games.
                </p>
              </div>
            </div>
            <button
              onClick={handleOpenCourses}
              className="shrink-0 inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-semibold transition-transform duration-150 active:scale-[0.98] cursor-pointer"
            >
              <span>Browse Courses</span>
              <ArrowRight className="w-4 h-4" />
            </button>
          </div>
        </div>
      </section>

      {/* 4. The Learning Experience Section */}
      <section id="learning-experience" className="py-20 sm:py-28 bg-white">
        <div className="max-w-7xl mx-auto px-4 sm:px-8">
          <div className="max-w-2xl mb-14">
            <h2 className="text-4xl sm:text-5xl font-bold tracking-tight text-slate-900">
              The Learning Experience
            </h2>
            <p className="text-slate-600 mt-3 text-base sm:text-lg">
              Designed to replace passive memorization with active exploration, instant feedback, and structured mentorship.
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-10">
            <div>
              <div className="w-11 h-11 rounded-2xl bg-emerald-50 flex items-center justify-center mb-5">
                <CheckCircle2 className="w-5 h-5 text-emerald-700" />
              </div>
              <h3 className="text-3xl font-bold text-slate-900 tracking-tight">Learn by doing</h3>
              <p className="mt-3 text-slate-600 text-sm leading-relaxed">
                Manipulate fractions, reflections, Soroban beads, and laser rays directly in interactive labs instead of static worksheets.
              </p>
            </div>

            <div>
              <div className="w-11 h-11 rounded-2xl bg-indigo-50 flex items-center justify-center mb-5">
                <Users className="w-5 h-5 text-indigo-700" />
              </div>
              <h3 className="text-3xl font-bold text-slate-900 tracking-tight">Learn with experts</h3>
              <p className="mt-3 text-slate-600 text-sm leading-relaxed">
                Follow curated video lectures from educators, join live classroom arenas, and track mastery across every topic.
              </p>
            </div>

            <div>
              <div className="w-11 h-11 rounded-2xl bg-amber-50 flex items-center justify-center mb-5">
                <Clock className="w-5 h-5 text-amber-700" />
              </div>
              <h3 className="text-3xl font-bold text-slate-900 tracking-tight">Learn on your schedule</h3>
              <p className="mt-3 text-slate-600 text-sm leading-relaxed">
                Self-paced courses and games available 24/7 across desktop and mobile, with progress synced to your account.
              </p>
            </div>
          </div>
        </div>
      </section>

      {/* 5. Learn Skills on the go Banner */}
      <section className="bg-slate-900 text-white py-20 sm:py-24">
        <div className="max-w-7xl mx-auto px-4 sm:px-8 flex flex-col lg:flex-row lg:items-center justify-between gap-8">
          <div className="max-w-3xl">
            <h2 className="text-4xl sm:text-5xl lg:text-6xl font-bold tracking-tight leading-[1.1]">
              Learn Skills on the go. Anytime, Anywhere.
            </h2>
            <p className="mt-4 text-slate-300 text-base sm:text-lg max-w-2xl">
              Create your free learner account in seconds or jump straight into the interactive games studio.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3 shrink-0">
            <button
              onClick={() => openAuthModal('sign-up')}
              className="px-6 py-3 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-semibold text-sm transition-transform duration-150 active:scale-[0.98] cursor-pointer"
            >
              Get Started Free
            </button>
            <button
              onClick={handleOpenGames}
              className="px-6 py-3 rounded-lg bg-white/10 hover:bg-white/15 border border-white/20 text-white font-semibold text-sm transition-transform duration-150 active:scale-[0.98] cursor-pointer"
            >
              Open Games Studio
            </button>
          </div>
        </div>
      </section>
    </div>
  );
};
