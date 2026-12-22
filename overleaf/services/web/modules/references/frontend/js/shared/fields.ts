import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'

/**
 * Translated labels of BibTeX fields and entry types. The field names and type
 * keys themselves stay as BibTeX writes them.
 */
function fieldLabels(t: TFunction): Record<string, string> {
  return {
    abstract: t('bib_field_abstract'),
    address: t('bib_field_address'),
    addendum: t('bib_field_addendum'),
    afterword: t('bib_field_afterword'),
    annotator: t('bib_field_annotator'),
    annote: t('bib_field_annote'),
    author: t('bib_field_author'),
    bookauthor: t('bib_field_bookauthor'),
    booksubtitle: t('bib_field_booksubtitle'),
    booktitle: t('bib_field_booktitle'),
    booktitleaddon: t('bib_field_booktitleaddon'),
    chapter: t('bib_field_chapter'),
    commentator: t('bib_field_commentator'),
    crossref: t('bib_field_crossref'),
    date: t('bib_field_date'),
    doi: t('bib_field_doi'),
    edition: t('bib_field_edition'),
    editor: t('bib_field_editor'),
    editora: t('bib_field_editora'),
    editorb: t('bib_field_editorb'),
    editorc: t('bib_field_editorc'),
    eid: t('bib_field_eid'),
    eprint: t('bib_field_eprint'),
    eprintclass: t('bib_field_eprintclass'),
    eprinttype: t('bib_field_eprinttype'),
    eventdate: t('bib_field_eventdate'),
    eventtitle: t('bib_field_eventtitle'),
    eventtitleaddon: t('bib_field_eventtitleaddon'),
    foreword: t('bib_field_foreword'),
    holder: t('bib_field_holder'),
    howpublished: t('bib_field_howpublished'),
    institution: t('bib_field_institution'),
    introduction: t('bib_field_introduction'),
    isbn: t('bib_field_isbn'),
    isrn: t('bib_field_isrn'),
    issn: t('bib_field_issn'),
    issue: t('bib_field_issue'),
    issuesubtitle: t('bib_field_issuesubtitle'),
    issuetitle: t('bib_field_issuetitle'),
    issuetitleaddon: t('bib_field_issuetitleaddon'),
    journal: t('bib_field_journal'),
    journalsubtitle: t('bib_field_journalsubtitle'),
    journaltitle: t('bib_field_journaltitle'),
    journaltitleaddon: t('bib_field_journaltitleaddon'),
    key: t('bib_field_key'),
    language: t('bib_field_language'),
    location: t('bib_field_location'),
    mainsubtitle: t('bib_field_mainsubtitle'),
    maintitle: t('bib_field_maintitle'),
    maintitleaddon: t('bib_field_maintitleaddon'),
    month: t('bib_field_month'),
    note: t('bib_field_note'),
    number: t('bib_field_number'),
    organization: t('bib_field_organization'),
    origlanguage: t('bib_field_origlanguage'),
    pages: t('bib_field_pages'),
    pagetotal: t('bib_field_pagetotal'),
    part: t('bib_field_part'),
    publisher: t('bib_field_publisher'),
    pubstate: t('bib_field_pubstate'),
    school: t('bib_field_school'),
    series: t('bib_field_series'),
    subtitle: t('bib_field_subtitle'),
    title: t('bib_field_title'),
    titleaddon: t('bib_field_titleaddon'),
    translator: t('bib_field_translator'),
    type: t('bib_field_type'),
    url: t('bib_field_url'),
    urldate: t('bib_field_urldate'),
    venue: t('bib_field_venue'),
    version: t('bib_field_version'),
    volume: t('bib_field_volume'),
    volumes: t('bib_field_volumes'),
    year: t('bib_field_year'),
  }
}

function typeLabels(t: TFunction): Record<string, string> {
  return {
    article: t('bib_type_article'),
    artwork: t('bib_type_artwork'),
    audio: t('bib_type_audio'),
    book: t('bib_type_book'),
    bookinbook: t('bib_type_bookinbook'),
    booklet: t('bib_type_booklet'),
    commentary: t('bib_type_commentary'),
    conference: t('bib_type_conference'),
    collection: t('bib_type_collection'),
    dataset: t('bib_type_dataset'),
    electronic: t('bib_type_electronic'),
    image: t('bib_type_image'),
    inproceedings: t('bib_type_inproceedings'),
    inbook: t('bib_type_inbook'),
    incollection: t('bib_type_incollection'),
    inreference: t('bib_type_inreference'),
    jurisdiction: t('bib_type_jurisdiction'),
    manual: t('bib_type_manual'),
    mastersthesis: t('bib_type_mastersthesis'),
    misc: t('bib_type_misc'),
    movie: t('bib_type_movie'),
    music: t('bib_type_music'),
    mvbook: t('bib_type_mvbook'),
    mvcollection: t('bib_type_mvcollection'),
    mvproceedings: t('bib_type_mvproceedings'),
    mvreference: t('bib_type_mvreference'),
    legal: t('bib_type_legal'),
    legislation: t('bib_type_legislation'),
    letter: t('bib_type_letter'),
    online: t('bib_type_online'),
    patent: t('bib_type_patent'),
    performance: t('bib_type_performance'),
    periodical: t('bib_type_periodical'),
    phdthesis: t('bib_type_phdthesis'),
    proceedings: t('bib_type_proceedings'),
    reference: t('bib_type_reference'),
    report: t('bib_type_report'),
    review: t('bib_type_review'),
    software: t('bib_type_software'),
    standard: t('bib_type_standard'),
    suppbook: t('bib_type_suppbook'),
    suppcollection: t('bib_type_suppcollection'),
    suppperiodical: t('bib_type_suppperiodical'),
    techreport: t('bib_type_techreport'),
    thesis: t('bib_type_thesis'),
    unpublished: t('bib_type_unpublished'),
    video: t('bib_type_video'),
    www: t('bib_type_www'),
  }
}

export function useBibtexLabels() {
  const { t } = useTranslation()
  return useMemo(() => {
    const fields = fieldLabels(t)
    const types = typeLabels(t)
    return {
      field: (name: string) => fields[name] ?? name,
      type: (key: string) => types[key] ?? key,
    }
  }, [t])
}

export function fieldHelp(name: string, t: TFunction): string {
  switch (name) {
    case 'address':
      return t('place_of_publication_or_event_location')
    case 'annote':
      return t('annotation_for_the_entry')
    case 'author':
    case 'editor':
    case 'editora':
    case 'editorb':
    case 'editorc':
    case 'translator':
    case 'annotator':
    case 'commentator':
    case 'bookauthor':
      return t('separate_multiple_names_with_and')
    case 'introduction':
      return t('author_of_the_introduction_separate_names_with_and')
    case 'foreword':
      return t('author_of_the_foreword_separate_names_with_and')
    case 'afterword':
      return t('author_of_the_afterword_separate_names_with_and')
    case 'crossref':
      return t('citation_key_of_a_related_entry')
    case 'doi':
      return t('doi_identifier_only_not_the_full_url')
    case 'eprint':
      return t('preprint_archive_identifier_example')
    case 'howpublished':
      return t('how_the_work_was_made_available_example')
    case 'key':
      return t('alphabetizing_key')
    case 'pages':
      return t('page_range')
    case 'titleaddon':
    case 'maintitleaddon':
    case 'booktitleaddon':
    case 'journaltitleaddon':
    case 'issuetitleaddon':
    case 'eventtitleaddon':
      return t('any_addition_to_the_title_not_part_of_the_original')
    case 'addendum':
      return t('any_closing_note_after_the_reference_details')
    case 'pubstate':
      return t('publication_status_example')
    case 'holder':
      return t('copyright_holder_typically_for_patents')
    case 'maintitle':
      return t('main_title_of_a_multi_volume_work')
    case 'eid':
      return t('electronic_identifier_article_id')
    case 'isbn':
      return t('international_standard_book_number')
    case 'issn':
      return t('international_standard_serial_number')
    case 'isrn':
      return t('report_identifier_equivalent_to_isbn')
    case 'eprintclass':
      return t('subject_class_for_the_preprint_example')
    case 'eprinttype':
      return t('archive_name_example')
    case 'urldate':
      return t('date_you_accessed_the_page')
    case 'origlanguage':
      return t('original_language_if_translation')
    default:
      return ''
  }
}

/** The fields offered by Add field, grouped as in the official form. */
export function fieldGroups(t: TFunction) {
  return [
    {
      label: t('field_group_common'),
      fields: ['abstract', 'subtitle', 'titleaddon', 'language', 'note', 'addendum', 'pubstate'],
    },
    {
      label: t('field_group_contributors'),
      fields: ['editor', 'editora', 'editorb', 'editorc', 'translator', 'annotator', 'commentator', 'introduction', 'foreword', 'afterword', 'bookauthor', 'holder'],
    },
    {
      label: t('field_group_books_and_volumes'),
      fields: ['maintitle', 'mainsubtitle', 'maintitleaddon', 'booktitle', 'booksubtitle', 'booktitleaddon', 'volume', 'volumes', 'part', 'edition', 'chapter', 'pages', 'pagetotal', 'eid'],
    },
    {
      label: t('field_group_periodicals_and_journals'),
      fields: ['journaltitle', 'journalsubtitle', 'journaltitleaddon', 'issuetitle', 'issuesubtitle', 'issuetitleaddon', 'issue'],
    },
    {
      label: t('field_group_events_and_conferences'),
      fields: ['eventtitle', 'eventtitleaddon', 'eventdate', 'venue'],
    },
    {
      label: t('field_group_publication_details'),
      fields: ['publisher', 'location', 'organization', 'institution', 'series', 'number', 'type', 'version', 'month', 'isbn', 'issn', 'isrn', 'howpublished'],
    },
    {
      label: t('field_group_digital_and_online'),
      fields: ['doi', 'eprint', 'eprintclass', 'eprinttype', 'url', 'urldate'],
    },
    {
      label: t('field_group_language_and_origin'),
      fields: ['origlanguage'],
    },
  ]
}
