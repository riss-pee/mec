import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  BookOpen,
  CheckCircle2,
  Gamepad2,
  Lock,
  PlayCircle,
  Sparkles,
  Video,
  CreditCard,
  RotateCcw,
  Search,
} from 'lucide-react';
import { useAuth } from '../../auth/AuthContext';
import { BillingPlan } from '../../../types/payments';
import {
  enrollInCourse,
  getAuthorizedLectureVideoUrl,
  getBillingPlans,
  getCompletedLessonIds,
  getCourseLessons,
  getCourseLibrary,
  getMyEnrollments,
  markLessonCompleted,
} from '../services/courseService';
import { Course, CourseEnrollment, CourseLesson } from '../types';
import { toast } from 'sonner';

interface CourseLibraryViewProps {
  onSelectModule: (moduleId: string) => void;
  onBackToHub: () => void;
}

function formatPrice(cents: number, currency: string): string {
  if (cents <= 0) return 'Free';
  const amount = cents / 100;
  return currency === 'INR' ? `₹${amount.toLocaleString('en-IN')}` : `${currency} ${amount.toFixed(2)}`;
}

function formatDuration(seconds: number | null): string | null {
  if (!seconds || seconds <= 0) return null;
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}

export const CourseLibraryView: React.FC<CourseLibraryViewProps> = ({
  onSelectModule,
  onBackToHub,
}) => {
  const { user, isAuthenticated, openAuthModal } = useAuth();
  const [courses, setCourses] = useState<Course[]>([]);
  const [enrollments, setEnrollments] = useState<CourseEnrollment[]>([]);
  const [billingPlans, setBillingPlans] = useState<BillingPlan[]>([]);
  const [selectedCourse, setSelectedCourse] = useState<Course | null>(null);
  const [lessons, setLessons] = useState<CourseLesson[]>([]);
  const [completedLessonIds, setCompletedLessonIds] = useState<Set<string>>(new Set());
  const [activeLesson, setActiveLesson] = useState<CourseLesson | null>(null);
  const [activeVideoUrl, setActiveVideoUrl] = useState<string | null>(null);
  const [tierFilter, setTierFilter] = useState<'all' | 'free' | 'paid'>('all');
  const [categoryFilter, setCategoryFilter] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [isLoading, setIsLoading] = useState(true);
  const [isLoadingLessons, setIsLoadingLessons] = useState(false);
  const [isLoadingVideo, setIsLoadingVideo] = useState(false);
  const detailRef = useRef<HTMLDivElement>(null);

  const handleSelectCourse = (course: Course) => {
    setSelectedCourse(course);
    if (typeof window !== 'undefined' && window.innerWidth < 1024) {
      setTimeout(() => {
        detailRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }, 60);
    }
  };

  useEffect(() => {
    let active = true;
    setIsLoading(true);
    Promise.all([
      getCourseLibrary().catch(() => []),
      user?.id ? getMyEnrollments(user.id).catch(() => []) : Promise.resolve([]),
      getBillingPlans().catch(() => []),
    ])
      .then(([courseList, enrollList, plans]) => {
        if (!active) return;
        setCourses(courseList);
        setEnrollments(enrollList);
        setBillingPlans(plans);
        if (courseList.length > 0 && !selectedCourse) {
          setSelectedCourse(courseList[0]);
        }
      })
      .finally(() => {
        if (active) setIsLoading(false);
      });
    return () => {
      active = false;
    };
  }, [user?.id]);

  useEffect(() => {
    if (!selectedCourse) {
      setLessons([]);
      setActiveLesson(null);
      setActiveVideoUrl(null);
      setCompletedLessonIds(new Set());
      return;
    }
    let active = true;
    setIsLoadingLessons(true);
    setActiveLesson(null);
    setActiveVideoUrl(null);
    Promise.all([
      getCourseLessons(selectedCourse.id),
      user?.id ? getCompletedLessonIds(user.id, selectedCourse.id).catch(() => []) : Promise.resolve([]),
    ])
      .then(([list, completed]) => {
        if (!active) return;
        setLessons(list);
        setCompletedLessonIds(new Set(completed));
      })
      .catch((err) => {
        if (active) toast.error(err.message || 'Failed to load lessons.');
      })
      .finally(() => {
        if (active) setIsLoadingLessons(false);
      });
    return () => {
      active = false;
    };
  }, [selectedCourse?.id, user?.id]);

  const handleOpenLesson = async (lesson: CourseLesson) => {
    setActiveLesson(lesson);
    setActiveVideoUrl(null);

    if (!lesson.hasAccess) {
      toast.info('This is paid content. Unlock a Pro plan once payments launch.');
      return;
    }

    if (lesson.lessonType === 'game' && lesson.gameId) {
      onSelectModule(lesson.gameId);
      return;
    }

    if (lesson.lessonType === 'video' && lesson.videoStoragePath) {
      setIsLoadingVideo(true);
      try {
        const signedUrl = await getAuthorizedLectureVideoUrl(lesson.id, lesson.videoStoragePath);
        setActiveVideoUrl(signedUrl);
      } catch (err: unknown) {
        toast.error(err instanceof Error ? err.message : 'Could not load video lecture.');
      } finally {
        setIsLoadingVideo(false);
      }
    }
  };

  const handleCompleteLesson = async (lesson: CourseLesson) => {
    if (!selectedCourse) return;
    if (!isAuthenticated || !user?.id) {
      toast.info('Sign in to save your lesson progress.');
      return;
    }
    try {
      const pct = await markLessonCompleted(user.id, selectedCourse.id, lesson.id, lessons.length);
      setCompletedLessonIds((prev) => new Set([...prev, lesson.id]));
      const updated = await getMyEnrollments(user.id);
      setEnrollments(updated);
      toast.success(`Lesson completed! Course progress: ${pct}%`);
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'Could not mark lesson complete.');
    }
  };

  const handleEnroll = async (course: Course) => {
    if (!isAuthenticated || !user?.id) {
      openAuthModal('sign-up');
      return;
    }
    if (!course.hasAccess) {
      toast.info('Paid enrollment will be enabled when payment checkout is activated.');
      return;
    }
    try {
      await enrollInCourse(user.id, course.id);
      const updated = await getMyEnrollments(user.id);
      setEnrollments(updated);
      toast.success(`Enrolled in ${course.title}!`);
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'Enrollment failed.');
    }
  };

  const filteredCourses = courses.filter((c) => {
    const matchesTier = tierFilter === 'all' ? true : c.accessTier === tierFilter;
    const matchesCat = categoryFilter === 'all' ? true : c.category === categoryFilter;
    const q = searchQuery.trim().toLowerCase();
    const matchesSearch =
      !q ||
      c.title.toLowerCase().includes(q) ||
      (c.tagline || '').toLowerCase().includes(q) ||
      (c.description || '').toLowerCase().includes(q);
    return matchesTier && matchesCat && matchesSearch;
  });

  const enrollmentByCourse = new Map(enrollments.map((e) => [e.courseId, e]));
  const activeLessonIndex = activeLesson ? lessons.findIndex((l) => l.id === activeLesson.id) : -1;
  const nextLesson =
    activeLessonIndex >= 0 && activeLessonIndex + 1 < lessons.length
      ? lessons[activeLessonIndex + 1]
      : null;

  const selectedProgressPct = selectedCourse
    ? enrollmentByCourse.get(selectedCourse.id)?.progressPct ??
      (lessons.length > 0 ? Math.round((completedLessonIds.size / lessons.length) * 100) : 0)
    : 0;

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 px-4 sm:px-8 py-10 font-sans">
      <div className="max-w-7xl mx-auto">
        {/* Header */}
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 mb-8">
          <div>
            <button
              onClick={onBackToHub}
              className="inline-flex items-center gap-2 text-xs font-semibold text-slate-600 hover:text-slate-900 bg-white border border-slate-200 px-3.5 py-1.5 rounded-lg shadow-xs transition-transform duration-150 active:scale-[0.98] cursor-pointer mb-3"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              Back to Home
            </button>
            <h1 className="text-3xl sm:text-4xl font-bold tracking-tight text-slate-900 flex items-center gap-3">
              <BookOpen className="w-8 h-8 text-emerald-600" />
              Course Library &amp; Video Lectures
            </h1>
            <p className="text-sm text-slate-600 mt-1.5">
              Structured STEM courses combining video lectures and interactive lab games.
            </p>
          </div>

          {/* Search & Filters */}
          <div className="flex flex-wrap items-center gap-2.5">
            <div className="relative w-full sm:w-56">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search courses..."
                className="w-full pl-9 pr-3 py-2 bg-white border border-slate-200 rounded-xl text-xs focus:outline-none focus:ring-2 focus:ring-emerald-500"
              />
            </div>

            <select
              value={categoryFilter}
              onChange={(e) => setCategoryFilter(e.target.value)}
              aria-label="Filter by subject"
              className="px-3 py-2 bg-white border border-slate-200 rounded-xl text-xs font-semibold text-slate-700 focus:outline-none focus:ring-2 focus:ring-emerald-500"
            >
              <option value="all">All Subjects</option>
              <option value="fractions">Fractions</option>
              <option value="geometry">Geometry</option>
              <option value="arithmetic">Arithmetic</option>
              <option value="physics">Physics</option>
            </select>

            <div className="flex items-center gap-1.5 bg-white p-1 border border-slate-200 rounded-xl shadow-xs">
              {(['all', 'free', 'paid'] as const).map((tier) => (
                <button
                  key={tier}
                  onClick={() => setTierFilter(tier)}
                  className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold capitalize cursor-pointer transition-colors ${
                    tierFilter === tier
                      ? 'bg-slate-900 text-white'
                      : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                  }`}
                >
                  {tier}
                </button>
              ))}
            </div>
          </div>
        </div>

        {isLoading ? (
          <div className="bg-white border border-slate-200 rounded-3xl p-12 text-center text-sm font-medium text-slate-500">
            Loading course catalog...
          </div>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            {/* Course Cards Column */}
            <div className="lg:col-span-5 space-y-4">
              {filteredCourses.length === 0 ? (
                <div className="bg-white border border-slate-200 rounded-3xl p-6 text-sm text-slate-600 flex items-center justify-between gap-3">
                  <span>No courses match this filter yet.</span>
                  <button
                    onClick={() => {
                      setTierFilter('all');
                      setCategoryFilter('all');
                      setSearchQuery('');
                    }}
                    className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-700 hover:underline cursor-pointer"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    Reset filters
                  </button>
                </div>
              ) : (
                filteredCourses.map((course) => {
                  const isSelected = selectedCourse?.id === course.id;
                  const enrollment = enrollmentByCourse.get(course.id);
                  return (
                    <button
                      type="button"
                      key={course.id}
                      onClick={() => handleSelectCourse(course)}
                      className={`w-full text-left p-6 rounded-3xl border cursor-pointer transition-all duration-200 ease-[cubic-bezier(0.23,1,0.32,1)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 ${
                        isSelected
                          ? 'bg-white border-emerald-500 ring-2 ring-emerald-500/20 shadow-md -translate-y-0.5'
                          : 'bg-white border-slate-200 shadow-xs hover:shadow-md hover:border-slate-300'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2 mb-3">
                        <span className="text-[11px] font-semibold uppercase tracking-wider px-2.5 py-0.5 rounded-full bg-slate-100 text-slate-700">
                          {course.category}
                        </span>
                        <span
                          className={`text-[11px] font-semibold px-2.5 py-0.5 rounded-full inline-flex items-center gap-1 ${
                            course.accessTier === 'paid'
                              ? 'bg-amber-100 text-amber-800'
                              : 'bg-emerald-100 text-emerald-800'
                          }`}
                        >
                          {course.accessTier === 'paid' ? (
                            <>
                              <Lock className="w-3 h-3" />
                              {formatPrice(course.priceCents, course.currency)}
                            </>
                          ) : (
                            'Free'
                          )}
                        </span>
                      </div>

                      <h2 className="text-lg font-bold text-slate-900">{course.title}</h2>
                      {course.tagline && (
                        <p className="text-xs text-slate-500 mt-1">{course.tagline}</p>
                      )}

                      <div className="flex items-center justify-between mt-4 pt-3 border-t border-slate-100 text-xs">
                        <span className="text-slate-500 font-medium">{course.gradeRange || 'All Grades'}</span>
                        {enrollment ? (
                          <span className="inline-flex items-center gap-1 text-emerald-700 font-semibold">
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            Enrolled ({enrollment.progressPct}%)
                          </span>
                        ) : (
                          <span className="font-semibold text-emerald-700">
                            {course.hasAccess ? 'Open Access →' : 'Pro Locked'}
                          </span>
                        )}
                      </div>
                    </button>
                  );
                })
              )}
            </div>

            {/* Selected Course Detail + Video Player */}
            <div ref={detailRef} className="lg:col-span-7 space-y-6 scroll-mt-6">
              {selectedCourse ? (
                <div className="bg-white border border-slate-200 rounded-3xl p-6 sm:p-7 shadow-xs">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-5 border-b border-slate-100">
                    <div>
                      <div className="flex items-center gap-2 mb-1.5">
                        <span
                          className={`text-[11px] font-semibold px-2.5 py-0.5 rounded-full ${
                            selectedCourse.accessTier === 'paid'
                              ? 'bg-amber-100 text-amber-800'
                              : 'bg-emerald-100 text-emerald-800'
                          }`}
                        >
                          {selectedCourse.accessTier === 'paid' ? 'Paid Course' : 'Free Course'}
                        </span>
                        {selectedCourse.gradeRange && (
                          <span className="text-xs text-slate-500 font-medium">
                            {selectedCourse.gradeRange}
                          </span>
                        )}
                      </div>
                      <h2 className="text-2xl font-bold text-slate-900">{selectedCourse.title}</h2>
                      {selectedCourse.description && (
                        <p className="text-sm text-slate-600 mt-1">{selectedCourse.description}</p>
                      )}
                    </div>

                    {!enrollmentByCourse.has(selectedCourse.id) && (
                      <button
                        onClick={() => handleEnroll(selectedCourse)}
                        className="shrink-0 px-4 py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white font-semibold text-xs rounded-xl shadow-xs transition-transform duration-150 active:scale-[0.98] cursor-pointer"
                      >
                        {selectedCourse.hasAccess
                          ? 'Enroll Free'
                          : `Unlock (${formatPrice(selectedCourse.priceCents, selectedCourse.currency)})`}
                      </button>
                    )}
                  </div>

                  {/* Course Progress Bar */}
                  {lessons.length > 0 && (
                    <div className="mt-4">
                      <div className="flex items-center justify-between text-xs font-medium text-slate-600 mb-1.5">
                        <span>Course Progress</span>
                        <span>
                          {completedLessonIds.size}/{lessons.length} lessons ({selectedProgressPct}%)
                        </span>
                      </div>
                      <div className="h-2 rounded-full bg-slate-100 overflow-hidden">
                        <div
                          className="h-full bg-emerald-600 transition-all duration-300"
                          style={{ width: `${selectedProgressPct}%` }}
                        />
                      </div>
                    </div>
                  )}

                  {/* Built-in Demo Video Lecture Preview */}
                  {!activeLesson && (
                    <div className="mt-5 p-4 bg-slate-900 text-white rounded-2xl border border-slate-800">
                      <div className="flex items-center justify-between mb-3">
                        <div className="flex items-center gap-2 text-sm font-semibold">
                          <Video className="w-4 h-4 text-emerald-400" />
                          Demo Lecture: Visualizing Equivalent Fractions
                        </div>
                        <span className="text-[11px] font-semibold px-2.5 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300">
                          Free Demo
                        </span>
                      </div>
                      <video
                        src="/videos/demo-lecture.webm"
                        controls
                        playsInline
                        className="w-full rounded-xl max-h-[360px] bg-black"
                      />
                    </div>
                  )}

                  {/* Active Video Lecture Player */}
                  {activeLesson && (
                    <div className="mt-5 p-4 bg-slate-900 text-white rounded-2xl border border-slate-800">
                      <div className="flex items-center justify-between mb-3 gap-2">
                        <div className="flex items-center gap-2 text-sm font-semibold truncate">
                          <Video className="w-4 h-4 text-emerald-400 shrink-0" />
                          <span className="truncate">{activeLesson.title}</span>
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          <span className="text-[11px] font-semibold px-2.5 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300">
                            Now Playing
                          </span>
                          <span className="text-[11px] font-semibold uppercase px-2.5 py-0.5 rounded-full bg-white/10">
                            {activeLesson.accessTier}
                          </span>
                        </div>
                      </div>

                      {!activeLesson.hasAccess ? (
                        <div className="py-8 px-4 text-center bg-slate-950/60 rounded-xl border border-white/10">
                          <Lock className="w-8 h-8 text-amber-400 mx-auto mb-2" />
                          <p className="font-semibold text-sm">This video lecture is for Paid / Pro members.</p>
                          <p className="text-xs text-slate-400 mt-1">
                            Payment checkout structure is prepared and will be enabled soon.
                          </p>
                        </div>
                      ) : isLoadingVideo ? (
                        <div className="py-10 text-center text-xs text-slate-300">
                          Generating secure video stream...
                        </div>
                      ) : activeVideoUrl ? (
                        <video
                          key={activeVideoUrl}
                          src={activeVideoUrl}
                          controls
                          controlsList="nodownload"
                          onEnded={() => handleCompleteLesson(activeLesson)}
                          className="w-full rounded-xl max-h-[380px] bg-black"
                        />
                      ) : (
                        <div className="py-6 text-center text-xs text-slate-400">
                          No video file attached to this lesson yet.
                        </div>
                      )}

                      <div className="mt-3 pt-3 border-t border-white/10 flex flex-wrap items-center justify-between gap-2 text-xs">
                        <button
                          type="button"
                          onClick={() => {
                            setActiveLesson(null);
                            setActiveVideoUrl(null);
                          }}
                          className="text-slate-300 hover:text-white cursor-pointer"
                        >
                          ← Back to Demo Preview
                        </button>
                        <div className="flex items-center gap-2">
                          {activeLesson.hasAccess && (
                            <button
                              type="button"
                              onClick={() => handleCompleteLesson(activeLesson)}
                              className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-semibold cursor-pointer inline-flex items-center gap-1"
                            >
                              <CheckCircle2 className="w-3.5 h-3.5" />
                              {completedLessonIds.has(activeLesson.id) ? 'Completed' : 'Mark Complete'}
                            </button>
                          )}
                          {nextLesson && (
                            <button
                              type="button"
                              onClick={() => handleOpenLesson(nextLesson)}
                              className="px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-white font-semibold cursor-pointer inline-flex items-center gap-1"
                            >
                              Next Lesson
                              <ArrowRight className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  )}

                  {/* Lessons List */}
                  <div className="mt-6">
                    <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400 mb-3">
                      Course Curriculum ({lessons.length})
                    </h3>
                    {isLoadingLessons ? (
                      <div className="text-xs text-slate-500 py-4">Loading lessons...</div>
                    ) : lessons.length === 0 ? (
                      <div className="p-5 rounded-2xl border border-dashed border-slate-200 text-sm text-slate-500 text-center">
                        No additional lectures uploaded to this course yet. Teachers can upload lectures from the Teacher Dashboard.
                      </div>
                    ) : (
                      <div className="space-y-2.5">
                        {lessons.map((lesson, idx) => {
                          const isDone = completedLessonIds.has(lesson.id);
                          const isPlaying = activeLesson?.id === lesson.id;
                          const durationLabel = formatDuration(lesson.videoDurationSeconds);
                          return (
                            <button
                              key={lesson.id}
                              onClick={() => handleOpenLesson(lesson)}
                              className={`w-full text-left p-3.5 rounded-2xl border flex items-center justify-between gap-3 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 ${
                                isPlaying
                                  ? 'bg-emerald-50 border-emerald-300'
                                  : 'bg-slate-50 border-slate-200 hover:bg-slate-100'
                              }`}
                            >
                              <div className="flex items-center gap-3 min-w-0">
                                <span
                                  className={`w-7 h-7 rounded-lg border flex items-center justify-center font-semibold text-xs shrink-0 ${
                                    isDone
                                      ? 'bg-emerald-600 border-emerald-600 text-white'
                                      : 'bg-white border-slate-200 text-slate-700'
                                  }`}
                                >
                                  {isDone ? <CheckCircle2 className="w-4 h-4" /> : idx + 1}
                                </span>
                                <div className="min-w-0">
                                  <div className="font-semibold text-sm text-slate-900 truncate">
                                    {lesson.title}
                                  </div>
                                  <div className="text-xs text-slate-500 flex items-center gap-2">
                                    {lesson.lessonType === 'game' ? (
                                      <span className="inline-flex items-center gap-1">
                                        <Gamepad2 className="w-3 h-3" /> Interactive Game
                                      </span>
                                    ) : (
                                      <span className="inline-flex items-center gap-1">
                                        <PlayCircle className="w-3 h-3" /> Video Lecture
                                      </span>
                                    )}
                                    {durationLabel && <span>• {durationLabel}</span>}
                                    {lesson.isPreview && (
                                      <span className="text-emerald-700 font-semibold">• Free Preview</span>
                                    )}
                                  </div>
                                </div>
                              </div>

                              {isPlaying ? (
                                <span className="text-xs font-semibold px-3 py-1 bg-emerald-600 text-white rounded-full shrink-0">
                                  Now Playing
                                </span>
                              ) : lesson.hasAccess ? (
                                <span className="text-xs font-semibold px-3 py-1 bg-emerald-100 text-emerald-800 rounded-full shrink-0">
                                  Play
                                </span>
                              ) : (
                                <span className="text-xs font-semibold px-3 py-1 bg-amber-100 text-amber-800 rounded-full inline-flex items-center gap-1 shrink-0">
                                  <Lock className="w-3 h-3" /> Paid
                                </span>
                              )}
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </div>
              ) : (
                <div className="bg-white border border-slate-200 rounded-3xl p-6 shadow-xs">
                  <div className="flex items-center justify-between mb-3">
                    <div className="flex items-center gap-2 text-base font-bold text-slate-900">
                      <Video className="w-5 h-5 text-emerald-600" />
                      Demo Lecture: Visualizing Equivalent Fractions
                    </div>
                    <span className="text-[11px] font-semibold px-2.5 py-0.5 rounded-full bg-emerald-100 text-emerald-800">
                      Free Demo
                    </span>
                  </div>
                  <video
                    src="/videos/demo-lecture.webm"
                    controls
                    playsInline
                    className="w-full rounded-2xl max-h-[380px] bg-black"
                  />
                </div>
              )}

              {/* Future Billing Plans Preview */}
              {billingPlans.length > 0 && (
                <div className="bg-white border border-slate-200 rounded-3xl p-6 shadow-xs">
                  <div className="flex items-center justify-between gap-2 mb-4">
                    <h3 className="text-base font-bold text-slate-900 flex items-center gap-2">
                      <CreditCard className="w-5 h-5 text-emerald-600" />
                      Membership Plans (Payment Integration Coming Soon)
                    </h3>
                    <span className="text-[11px] font-semibold uppercase px-2.5 py-0.5 bg-slate-100 text-slate-600 rounded-full">
                      Preview
                    </span>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    {billingPlans.map((plan) => (
                      <div key={plan.id} className="p-4 rounded-2xl border border-slate-200 bg-slate-50/70">
                        <div className="font-bold text-sm text-slate-900">{plan.name}</div>
                        <div className="text-lg font-bold text-slate-900 mt-1">
                          {formatPrice(plan.priceCents, plan.currency)}
                          {plan.priceCents > 0 && (
                            <span className="text-xs font-normal text-slate-500">
                              /{plan.billingInterval}
                            </span>
                          )}
                        </div>
                        <ul className="mt-2.5 space-y-1 text-xs text-slate-600">
                          {plan.features.map((f, i) => (
                            <li key={i} className="flex items-start gap-1.5">
                              <Sparkles className="w-3.5 h-3.5 text-emerald-600 shrink-0 mt-0.5" />
                              <span>{f}</span>
                            </li>
                          ))}
                        </ul>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
