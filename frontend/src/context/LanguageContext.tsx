import React, { createContext, useCallback, useContext, useMemo, useState, useEffect } from "react";
import { Language, translations } from "../utils/i18n";

interface LanguageContextType {
  language: Language;
  setLanguage: (lang: Language) => void;
  t: (key: keyof typeof translations.vi) => string;
}

const LanguageContext = createContext<LanguageContextType>({} as LanguageContextType);

export const LanguageProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [language, setLanguage] = useState<Language>(()=>{
    try{const saved=localStorage.getItem("groupdeal_lang");if(saved==="vi"||saved==="en")return saved;}catch{}
    return "en";
  });

  useEffect(() => {
    document.documentElement.lang=language;
  }, [language]);

  const handleSetLang = useCallback((lang: Language) => {
    setLanguage(lang);
    try{localStorage.setItem("groupdeal_lang", lang);}catch{}
  }, []);

  const t = useCallback((key: keyof typeof translations.vi): string => {
    const dict = translations[language] || translations.vi;
    return dict[key] || translations.vi[key] || (key as string);
  }, [language]);

  const value = useMemo(() => ({ language, setLanguage: handleSetLang, t }), [language, handleSetLang, t]);

  return (
    <LanguageContext.Provider value={value}>
      {children}
    </LanguageContext.Provider>
  );
};

export const useLanguage = () => useContext(LanguageContext);
