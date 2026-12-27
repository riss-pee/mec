import React, { useEffect, useState } from 'react';
import {
  UploadCloud,
  Plus,
  Video,
  Lock,
  Globe,
  Film,
  Trash2,
  ArrowUp,
  ArrowDown,
  Eye,
} from 'lucide-react';
import { useAuth } from '../../auth/AuthContext';
import { ContentAccessTier } from '../../../types/payments';
import {
  createCourse,
  deleteCourse,
  deleteLesson,
  getCourseLessons,
  getCourseLibrary,
  updateCourse,
  updateLesson,
  uploadLectureVideoAndCreateLesson,
} from '../services/courseService';
import { Course, CourseLesson } from '../types';
import { toast } from 'sonner';

function getVideoDurationSeconds(file: File): Promise<number | undefined> {
  return new Promise((resolve) => {
    const video = document.createElement('video');
    video.preload = 'metadata';
    const objectUrl = URL.createObjectURL(file);
    video.onloadedmetadata = () => {
      URL.revokeObjectURL(objectUrl);
      const dur = Number.isFinite(video.duration) ? Math.round(video.duration) : undefined;
      resolve(dur);
    };
    video.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      resolve(undefined);
    };
    video.src = objectUrl;
  });
}

export const TeacherVideoUploadPanel: React.FC = () => {
  const { user } = useAuth();
  const [courses, setCourses] = useState<Course[]>([]);
  const [selectedCourseId, setSelectedCourseId] = useState<string>('');
  const [lessons, setLessons] = useState<CourseLesson[]>([]);

  // New Course State
  const [newCourseTitle, setNewCourseTitle] = useState('');
  const [newCourseTagline, setNewCourseTagline] = useState('');
  const [newCourseCategory, setNewCourseCategory] = useState('fractions');
  const [newCourseTier, setNewCourseTier] = useState<ContentAccessTier>('free');
  const [newCoursePriceInr, setNewCoursePriceInr] = useState('499');
  const [isCreatingCourse, setIsCreatingCourse] = useState(false);

  // Upload Video Lecture State
  const [lessonTitle, setLessonTitle] = useState('');
  const [lessonDescription, setLessonDescription] = useState('');
  const [lessonTier, setLessonTier] = useState<ContentAccessTier>('free');
  const [isPreview, setIsPreview] = useState(false);
  const [videoFile, setVideoFile] = useState<File | null>(null);
  const [isUploading, setIsUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<number>(0);

  const loadCourses = async () => {
    try {
      const list = await getCourseLibrary();
      setCourses(list);
      if (list.length > 0 && !selectedCourseId) {
        setSelectedCourseId(list[0].id);
      }
    } catch (err: any) {
      toast.error(err.message || 'Failed to load courses.');
    }
  };

  useEffect(() => {
    loadCourses();
  }, []);

  const refreshLessons = async (courseId: string) => {
    if (!courseId) {
      setLessons([]);
      return;
    }
    try {
      const list = await getCourseLessons(courseId);
      setLessons(list);
    } catch {
      setLessons([]);
    }
  };

  useEffect(() => {
    refreshLessons(selectedCourseId);
  }, [selectedCourseId]);

  const handleCreateCourse = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newCourseTitle.trim()) {
      toast.error('Please enter a course title.');
      return;
    }
    setIsCreatingCourse(true);
    try {
      const created = await createCourse({
        id: newCourseTitle,
        title: newCourseTitle,
        tagline: newCourseTagline,
        category: newCourseCategory,
        color: newCourseTier === 'paid' ? '#38BDF8' : '#059669',
        accessTier: newCourseTier,
        priceCents: newCourseTier === 'paid' ? Math.round(Number(newCoursePriceInr || 0) * 100) : 0,
        createdBy: user?.id,
      });
      toast.success(`Course "${created.title}" created.`);
      setNewCourseTitle('');
      setNewCourseTagline('');
      await loadCourses();
      setSelectedCourseId(created.id);
    } catch (err: any) {
      toast.error(err.message || 'Could not create course.');
    } finally {
      setIsCreatingCourse(false);
    }
  };

  const handleUploadLecture = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedCourseId) {
      toast.error('Select a course first.');
      return;
    }
    if (!lessonTitle.trim() || !videoFile) {
      toast.error('Please enter a lecture title and choose a video file.');
      return;
    }

    setIsUploading(true);
    setUploadProgress(0);
    try {
      const detectedDuration = await getVideoDurationSeconds(videoFile);
      const created = await uploadLectureVideoAndCreateLesson({
        courseId: selectedCourseId,
        title: lessonTitle,
        description: lessonDescription,
        file: videoFile,
        accessTier: lessonTier,
        isPreview,
        sortOrder: lessons.length + 1,
        videoDurationSeconds: detectedDuration,
        createdBy: user?.id,
        onProgress: (pct) => setUploadProgress(pct),
      });
      toast.success(`Uploaded "${created.title}" to private lecture storage.`);
      setLessonTitle('');
      setLessonDescription('');
      setVideoFile(null);
      await refreshLessons(selectedCourseId);
    } catch (err: any) {
      toast.error(err.message || 'Failed to upload video lecture.');
    } finally {
      setIsUploading(false);
      setUploadProgress(0);
    }
  };

  const handleToggleTier = async (lesson: CourseLesson) => {
    const nextTier: ContentAccessTier = lesson.accessTier === 'paid' ? 'free' : 'paid';
    try {
      await updateLesson(lesson.id, { accessTier: nextTier });
      toast.success(`"${lesson.title}" set to ${nextTier.toUpperCase()}.`);
      await refreshLessons(selectedCourseId);
    } catch (err: any) {
      toast.error(err.message || 'Could not update access tier.');
    }
  };

  const handleTogglePreview = async (lesson: CourseLesson) => {
    try {
      await updateLesson(lesson.id, { isPreview: !lesson.isPreview });
      toast.success(
        !lesson.isPreview ? `"${lesson.title}" marked as Free Preview.` : `Free Preview disabled.`
      );
      await refreshLessons(selectedCourseId);
    } catch (err: any) {
      toast.error(err.message || 'Could not update preview setting.');
    }
  };

  const handleMoveLesson = async (index: number, direction: -1 | 1) => {
    const targetIdx = index + direction;
    if (targetIdx < 0 || targetIdx >= lessons.length) return;
    const current = lessons[index];
    const swapWith = lessons[targetIdx];
    try {
      await Promise.all([
        updateLesson(current.id, { sortOrder: targetIdx + 1 }),
        updateLesson(swapWith.id, { sortOrder: index + 1 }),
      ]);
      await refreshLessons(selectedCourseId);
    } catch (err: any) {
      toast.error(err.message || 'Could not reorder lessons.');
    }
  };

  const handleDeleteLesson = async (lesson: CourseLesson) => {
    try {
      await deleteLesson(lesson.id, lesson.videoStoragePath);
      toast.success(`Deleted "${lesson.title}".`);
      await refreshLessons(selectedCourseId);
    } catch (err: any) {
      toast.error(err.message || 'Could not delete lesson.');
    }
  };

  const selectedCourseObj = courses.find((c) => c.id === selectedCourseId) || null;

  const handleToggleCourseTier = async () => {
    if (!selectedCourseObj) return;
    const nextTier: ContentAccessTier = selectedCourseObj.accessTier === 'paid' ? 'free' : 'paid';
    try {
      await updateCourse(selectedCourseObj.id, {
        accessTier: nextTier,
        priceCents: nextTier === 'paid' ? selectedCourseObj.priceCents || 49900 : 0,
      });
      toast.success(`Course "${selectedCourseObj.title}" is now ${nextTier.toUpperCase()}.`);
      await loadCourses();
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'Could not update course.');
    }
  };

  const handleDeleteSelectedCourse = async () => {
    if (!selectedCourseObj) return;
    try {
      await deleteCourse(selectedCourseObj.id);
      toast.success(`Deleted course "${selectedCourseObj.title}".`);
      setSelectedCourseId('');
      await loadCourses();
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'Could not delete course.');
    }
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 font-sans">
      {/* Left: Upload Video Lecture & Lesson Manager */}
      <div className="lg:col-span-7 bg-white border border-slate-200 rounded-3xl p-6 shadow-xs">
        <h3 className="text-lg font-bold text-slate-900 flex items-center gap-2 mb-1">
          <UploadCloud className="w-5 h-5 text-emerald-600" />
          Upload Video Lecture
        </h3>
        <p className="text-xs text-slate-500 mb-5">
          Videos are stored in the private <code className="bg-slate-100 px-1 rounded">lecture-videos</code> bucket and streamed via backend-signed URLs according to Free/Paid access.
        </p>

        <form onSubmit={handleUploadLecture} className="space-y-4">
          <div>
            <div className="flex items-center justify-between mb-1">
              <label className="block text-xs font-semibold text-slate-700">Target Course</label>
              {selectedCourseObj && (
                <div className="flex items-center gap-2 text-[11px]">
                  <button
                    type="button"
                    onClick={handleToggleCourseTier}
                    className="px-2 py-0.5 rounded bg-slate-100 hover:bg-slate-200 font-semibold text-slate-700 cursor-pointer"
                  >
                    Switch to {selectedCourseObj.accessTier === 'paid' ? 'Free' : 'Paid'}
                  </button>
                  <button
                    type="button"
                    onClick={handleDeleteSelectedCourse}
                    className="px-2 py-0.5 rounded bg-rose-50 hover:bg-rose-100 font-semibold text-rose-700 cursor-pointer"
                  >
                    Delete Course
                  </button>
                </div>
              )}
            </div>
            <select
              value={selectedCourseId}
              onChange={(e) => setSelectedCourseId(e.target.value)}
              className="w-full px-3 py-2.5 border border-slate-300 rounded-xl bg-white text-sm font-medium focus:outline-none focus:ring-2 focus:ring-emerald-500"
            >
              {courses.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.title} ({c.accessTier.toUpperCase()})
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">Lecture Title</label>
            <input
              type="text"
              value={lessonTitle}
              onChange={(e) => setLessonTitle(e.target.value)}
              placeholder="e.g. Introduction to Equivalent Fractions"
              className="w-full px-3 py-2.5 border border-slate-300 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">Description (Optional)</label>
            <textarea
              rows={2}
              value={lessonDescription}
              onChange={(e) => setLessonDescription(e.target.value)}
              placeholder="What students will learn in this lecture..."
              className="w-full px-3 py-2 border border-slate-300 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Access Tier</label>
              <select
                value={lessonTier}
                onChange={(e) => setLessonTier(e.target.value as ContentAccessTier)}
                className="w-full px-3 py-2.5 border border-slate-300 rounded-xl bg-white text-sm font-medium focus:outline-none focus:ring-2 focus:ring-emerald-500"
              >
                <option value="free">Free (All Learners)</option>
                <option value="paid">Paid (Pro / Entitled Only)</option>
              </select>
            </div>

            <label className="flex items-center gap-2.5 pt-6 cursor-pointer text-xs font-semibold text-slate-700">
              <input
                type="checkbox"
                checked={isPreview}
                onChange={(e) => setIsPreview(e.target.checked)}
                className="w-4 h-4 accent-emerald-600"
              />
              Allow as Free Preview
            </label>
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              Video File (MP4 / WebM / MOV, max 500MB)
            </label>
            <input
              type="file"
              accept="video/mp4,video/webm,video/ogg,video/quicktime"
              onChange={(e) => setVideoFile(e.target.files?.[0] || null)}
              className="w-full text-xs file:mr-3 file:py-2 file:px-4 file:rounded-xl file:border-0 file:bg-emerald-50 file:text-emerald-800 file:font-semibold hover:file:bg-emerald-100 file:cursor-pointer"
            />
          </div>

          {isUploading && (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-xs font-semibold text-slate-600">
                <span>Uploading to private storage...</span>
                <span>{uploadProgress}%</span>
              </div>
              <div className="h-2 rounded-full bg-slate-100 overflow-hidden">
                <div
                  className="h-full bg-emerald-600 transition-all duration-150"
                  style={{ width: `${uploadProgress}%` }}
                />
              </div>
            </div>
          )}

          <button
            type="submit"
            disabled={isUploading}
            className="w-full py-3 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white font-semibold text-sm rounded-xl shadow-xs transition-transform duration-150 active:scale-[0.98] cursor-pointer flex items-center justify-center gap-2"
          >
            <Video className="w-4 h-4" />
            {isUploading ? `Uploading (${uploadProgress}%)...` : 'Upload & Publish Lecture'}
          </button>
        </form>

        {/* Lesson Management List */}
        <div className="mt-6 pt-5 border-t border-slate-100">
          <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-400 mb-3">
            Manage Lectures in Selected Course ({lessons.length})
          </h4>
          {lessons.length === 0 ? (
            <p className="text-xs text-slate-500">No lectures uploaded for this course yet.</p>
          ) : (
            <div className="space-y-2">
              {lessons.map((l, idx) => (
                <div
                  key={l.id}
                  className="p-3 rounded-2xl border border-slate-200 bg-slate-50/70 flex flex-wrap items-center justify-between gap-2 text-xs"
                >
                  <div className="flex items-center gap-2 font-semibold text-slate-900 min-w-0">
                    <Film className="w-4 h-4 text-emerald-600 shrink-0" />
                    <span className="truncate">{l.title}</span>
                  </div>

                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => handleToggleTier(l)}
                      className={`px-2.5 py-1 rounded-lg font-semibold inline-flex items-center gap-1 cursor-pointer ${
                        l.accessTier === 'paid'
                          ? 'bg-amber-100 text-amber-800 hover:bg-amber-200'
                          : 'bg-emerald-100 text-emerald-800 hover:bg-emerald-200'
                      }`}
                      title="Toggle Free / Paid"
                    >
                      {l.accessTier === 'paid' ? <Lock className="w-3 h-3" /> : <Globe className="w-3 h-3" />}
                      {l.accessTier}
                    </button>

                    <button
                      type="button"
                      onClick={() => handleTogglePreview(l)}
                      className={`px-2 py-1 rounded-lg font-semibold inline-flex items-center gap-1 cursor-pointer ${
                        l.isPreview
                          ? 'bg-indigo-100 text-indigo-800'
                          : 'bg-white border border-slate-200 text-slate-500'
                      }`}
                      title="Toggle Free Preview"
                    >
                      <Eye className="w-3 h-3" />
                      Preview
                    </button>

                    <button
                      type="button"
                      disabled={idx === 0}
                      onClick={() => handleMoveLesson(idx, -1)}
                      className="p-1.5 rounded-lg bg-white border border-slate-200 text-slate-600 hover:text-slate-900 disabled:opacity-40 cursor-pointer"
                      aria-label="Move up"
                    >
                      <ArrowUp className="w-3.5 h-3.5" />
                    </button>

                    <button
                      type="button"
                      disabled={idx === lessons.length - 1}
                      onClick={() => handleMoveLesson(idx, 1)}
                      className="p-1.5 rounded-lg bg-white border border-slate-200 text-slate-600 hover:text-slate-900 disabled:opacity-40 cursor-pointer"
                      aria-label="Move down"
                    >
                      <ArrowDown className="w-3.5 h-3.5" />
                    </button>

                    <button
                      type="button"
                      onClick={() => handleDeleteLesson(l)}
                      className="p-1.5 rounded-lg bg-rose-50 text-rose-600 hover:bg-rose-100 cursor-pointer"
                      aria-label="Delete lesson"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Right: Create Course Form */}
      <div className="lg:col-span-5 bg-white border border-slate-200 rounded-3xl p-6 shadow-xs h-fit">
        <h3 className="text-lg font-bold text-slate-900 flex items-center gap-2 mb-4">
          <Plus className="w-5 h-5 text-emerald-600" />
          Create New Course
        </h3>

        <form onSubmit={handleCreateCourse} className="space-y-3.5">
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">Course Title</label>
            <input
              type="text"
              value={newCourseTitle}
              onChange={(e) => setNewCourseTitle(e.target.value)}
              placeholder="e.g. Algebra & Number Lines"
              className="w-full px-3 py-2.5 border border-slate-300 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">Tagline</label>
            <input
              type="text"
              value={newCourseTagline}
              onChange={(e) => setNewCourseTagline(e.target.value)}
              placeholder="Short summary for the library card"
              className="w-full px-3 py-2.5 border border-slate-300 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500"
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Category</label>
              <select
                value={newCourseCategory}
                onChange={(e) => setNewCourseCategory(e.target.value)}
                className="w-full px-3 py-2.5 border border-slate-300 rounded-xl bg-white text-sm"
              >
                <option value="fractions">Fractions</option>
                <option value="geometry">Geometry</option>
                <option value="arithmetic">Arithmetic</option>
                <option value="physics">Physics</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Access Tier</label>
              <select
                value={newCourseTier}
                onChange={(e) => setNewCourseTier(e.target.value as ContentAccessTier)}
                className="w-full px-3 py-2.5 border border-slate-300 rounded-xl bg-white text-sm"
              >
                <option value="free">Free</option>
                <option value="paid">Paid</option>
              </select>
            </div>
          </div>

          {newCourseTier === 'paid' && (
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Price (INR)</label>
              <input
                type="number"
                min="0"
                value={newCoursePriceInr}
                onChange={(e) => setNewCoursePriceInr(e.target.value)}
                className="w-full px-3 py-2.5 border border-slate-300 rounded-xl text-sm"
              />
            </div>
          )}

          <button
            type="submit"
            disabled={isCreatingCourse}
            className="w-full py-2.5 bg-slate-900 hover:bg-slate-800 disabled:opacity-50 text-white font-semibold text-sm rounded-xl shadow-xs transition-transform duration-150 active:scale-[0.98] cursor-pointer"
          >
            {isCreatingCourse ? 'Creating...' : 'Create Course'}
          </button>
        </form>
      </div>
    </div>
  );
};
