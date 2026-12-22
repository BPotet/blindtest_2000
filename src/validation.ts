import { z } from 'zod';
import { parseYouTubeId } from './game/youtube';

// Schémas de validation pour toute entrée non fiable (payloads Socket.IO envoyés
// par des téléphones arbitraires, corps de requêtes HTTP). Rien ne franchit la
// frontière navigateur -> serveur sans passer par ici.

export const createRoomSchema = z.object({
  quizId: z.string().min(1).max(100),
  mode: z.enum(['solo', 'teams']).optional(),
  combo: z.boolean().optional(),
  playerAudio: z.boolean().optional(),
  // Révélation manuelle : à la fin du minuteur, la manche attend que l'hôte
  // révèle (il peut rejouer l'extrait). Par défaut, révélation automatique.
  manualReveal: z.boolean().optional(),
});

// Recherche d'extraits officiels de 30 s (iTunes/Deezer) pour l'éditeur.
export const previewSearchSchema = z.object({
  q: z.string().trim().min(2).max(120),
});

// Vérification de disponibilité/audio d'une vidéo YouTube depuis le constructeur.
export const youtubeVerifySchema = z.object({
  url: z.string().trim().min(1).max(500),
});

// Import d'un blindtest depuis une playlist YouTube.
// `save: true` = mode « surprise » : le serveur crée directement le quiz sans
// jamais renvoyer les morceaux à l'hôte (il ne connaît pas les réponses).
// `save` absent/false = mode relecture : renvoie un brouillon pour le constructeur.
export const importYoutubeSchema = z.object({
  url: z.string().min(1).max(500),
  title: z.string().max(120).optional(),
  startSeconds: z.number().int().min(0).max(36000).optional(),
  durationSeconds: z.number().int().min(5).max(60).optional(),
  maxRounds: z.number().int().min(1).max(100).optional(),
  save: z.boolean().optional(),
});

// Génération d'un quiz par IA à partir d'un thème ou d'une chanson de référence.
// Le thème est un simple sujet (2 à 300 caractères), jamais une instruction.
export const generateQuizSchema = z.object({
  theme: z
    .string()
    .trim()
    .min(2, 'Le thème doit faire au moins 2 caractères.')
    .max(300, 'Le thème doit faire au plus 300 caractères.'),
  count: z
    .number()
    .int('Le nombre de manches doit être un entier.')
    .min(1, 'Le nombre de manches doit être compris entre 1 et 100.')
    .max(100, 'Le nombre de manches doit être compris entre 1 et 100.')
    .optional(),
  mode: z.enum(['theme', 'song']).optional(),
  // Type de manches : extraits audio (défaut, rétrocompatible) ou images sans audio.
  mediaMode: z.enum(['audio', 'image']).optional(),
  durationSeconds: z.number().int().min(5).max(30).optional(),
  title: z.string().trim().max(120).optional(),
});

export type GenerateQuizInput = z.infer<typeof generateQuizSchema>;

// Édition conversationnelle par IA : message courant + historique borné (20
// messages max, 1000 caractères chacun) + brouillon local du constructeur
// (0 à 100 manches). Le brouillon et l'historique sont des données non fiables
// côté serveur (jamais exécutées comme instructions, voir src/game/ai-quiz-chat.ts).
const chatOptionalHttpUrl = z
  .string()
  .max(500)
  .optional()
  .transform((value, ctx) => {
    const v = (value ?? '').trim();
    if (!v) return undefined;
    if (!/^https?:\/\/.+/i.test(v)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'URL invalide (http(s) attendu).' });
      return z.NEVER;
    }
    return v;
  });

const aiChatDraftRoundSchema = z.object({
  youtube: z
    .string()
    .max(500)
    .optional()
    .transform((value, ctx) => {
      const v = (value ?? '').trim();
      if (!v) return '';
      const id = parseYouTubeId(v);
      if (!id) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Lien YouTube invalide.' });
        return z.NEVER;
      }
      return id;
    }),
  image: chatOptionalHttpUrl,
  audioSource: z.enum(['youtube', 'preview']).optional(),
  previewProvider: z
    .enum(['itunes', 'deezer'])
    .optional()
    .or(z.literal(''))
    .transform((v) => (v === '' ? undefined : v)),
  previewProviderId: z
    .string()
    .max(200)
    .optional()
    .transform((value) => (value ?? '').trim() || undefined),
  previewUrl: chatOptionalHttpUrl,
  artworkUrl: chatOptionalHttpUrl,
  previewTitle: z
    .string()
    .max(200)
    .optional()
    .transform((value) => (value ?? '').trim() || undefined),
  previewArtist: z
    .string()
    .max(200)
    .optional()
    .transform((value) => (value ?? '').trim() || undefined),
  startSeconds: z.number().int().min(0).max(36000).optional().default(0),
  durationSeconds: z.number().int().min(5).max(60).optional().default(20),
  question: z.string().max(200).optional().default(''),
  options: z.array(z.string().max(120)).max(6).optional().default([]),
  correctIndex: z.number().int().min(0).max(5).optional().default(0),
  answerLabel: z
    .string()
    .max(200)
    .optional()
    .transform((value) => (value ?? '').trim() || undefined),
});

export const aiChatSchema = z
  .object({
    message: z
      .string()
      .trim()
      .min(1, "Le message ne peut pas être vide.")
      .max(1000, 'Le message doit faire au plus 1000 caractères.'),
    history: z
      .array(
        z
          .object({
            role: z.enum(['user', 'assistant']),
            content: z.string().trim().min(1).max(1000),
          })
          .strict(),
      )
      .max(20)
      .optional(),
    draft: z
      .object({
        title: z.string().trim().max(120).optional().default(''),
        theme: z.string().trim().max(300).optional(),
        rounds: z.array(aiChatDraftRoundSchema).max(100).optional().default([]),
      })
      .strict(),
  })
  .strict();

export type AiChatSchemaInput = z.infer<typeof aiChatSchema>;

// Inscription / connexion d'un compte hôte. Nom sobre (lettres/chiffres/._-),
// mot de passe d'au moins 6 caractères.
export const credentialsSchema = z.object({
  username: z
    .string()
    .trim()
    .min(3, 'Le nom doit faire au moins 3 caractères.')
    .max(40)
    .regex(/^[\p{L}\p{N}._-]+$/u, 'Lettres, chiffres, point, tiret et underscore uniquement.'),
  password: z.string().min(6, 'Le mot de passe doit faire au moins 6 caractères.').max(200),
});

export const joinRoomSchema = z.object({
  code: z.string().min(3).max(10),
  pseudo: z.string().min(1).max(40),
  team: z.string().max(40).optional(),
});

export const reconnectSchema = z.object({
  code: z.string().min(3).max(10),
  playerId: z.string().min(1).max(100),
});

// Un joueur encore sur l'écran de choix d'équipe « observe » la salle pour
// recevoir en direct les équipes créées par d'autres téléphones.
export const watchRoomSchema = z.object({
  code: z.string().min(3).max(10),
});

export const hostReconnectSchema = z.object({
  code: z.string().min(3).max(10),
  hostToken: z.string().min(1).max(100),
});

export const answerSchema = z.object({
  optionIndex: z.number().int().min(0).max(5),
});

export const kickSchema = z.object({
  playerId: z.string().min(1).max(100),
});

export const resumeSchema = z.object({
  remainingSeconds: z.number().min(0).max(600),
});

// Mode auto : l'hôte relaie aux joueurs le temps restant avant la manche suivante.
export const autoNextSchema = z.object({
  seconds: z.number().int().min(1).max(60),
  isLast: z.boolean().optional(),
});

const roundInputSchema = z.object({
  // Facultatif : sans lien, la manche est une simple question de quiz (pas d'extrait).
  youtube: z
    .string()
    .optional()
    .transform((value, ctx) => {
      const v = (value ?? '').trim();
      if (!v) return ''; // manche « quiz pur », sans vidéo
      const id = parseYouTubeId(v);
      if (!id) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Lien YouTube invalide.' });
        return z.NEVER;
      }
      return id;
    }),
  // Facultatif : indice visuel (URL d'image), alternative à la vidéo.
  image: z
    .string()
    .optional()
    .transform((value, ctx) => {
      const v = (value ?? '').trim();
      if (!v) return '';
      if (v.length > 500 || !/^https?:\/\/.+/i.test(v)) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: "URL d'image invalide (http(s) attendu)." });
        return z.NEVER;
      }
      return v;
    }),
  // Extrait audio officiel de 30 s (alternative/complément à YouTube).
  audioSource: z.enum(['youtube', 'preview']).optional(),
  previewProvider: z.enum(['itunes', 'deezer']).optional(),
  previewProviderId: z
    .string()
    .optional()
    .transform((value) => (value ?? '').trim() || undefined),
  previewUrl: z
    .string()
    .optional()
    .transform((value, ctx) => {
      const v = (value ?? '').trim();
      if (!v) return undefined;
      if (v.length > 500 || !/^https?:\/\/.+/i.test(v)) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: "URL d'extrait invalide (http(s) attendu)." });
        return z.NEVER;
      }
      return v;
    }),
  artworkUrl: z
    .string()
    .optional()
    .transform((value, ctx) => {
      const v = (value ?? '').trim();
      if (!v) return undefined;
      if (v.length > 500 || !/^https?:\/\/.+/i.test(v)) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'URL de pochette invalide (http(s) attendu).' });
        return z.NEVER;
      }
      return v;
    }),
  startSeconds: z.number().int().min(0).max(36000),
  durationSeconds: z.number().int().min(5).max(60),
  question: z.string().min(1).max(200),
  options: z.array(z.string().min(1).max(120)).min(2).max(6),
  correctIndex: z.number().int().min(0).max(5),
  // Facultatif : si vide, on retombe sur la bonne proposition (voir mapValidatedRounds).
  answerLabel: z.string().max(200).optional(),
});

export const createQuizSchema = z
  .object({
    title: z.string().min(1).max(120),
    rounds: z.array(roundInputSchema).min(1).max(100),
  })
  .superRefine((data, ctx) => {
    data.rounds.forEach((round, index) => {
      if (round.correctIndex >= round.options.length) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['rounds', index, 'correctIndex'],
          message: 'La bonne réponse doit désigner une proposition existante.',
        });
      }
      const isPreview = round.audioSource === 'preview' || Boolean(round.previewProvider || round.previewProviderId);
      if (isPreview) {
        if (!round.previewProvider || !round.previewProviderId) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['rounds', index, 'previewProvider'],
            message: "Fournisseur et identifiant d'extrait requis pour une manche preview.",
          });
        }
        if (round.durationSeconds > 30) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['rounds', index, 'durationSeconds'],
            message: 'Un extrait officiel est limité à 30 secondes.',
          });
        }
      }
    });
  });

export type CreateQuizInput = z.infer<typeof createQuizSchema>;
